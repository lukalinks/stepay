import {
    MENU_LIST_ROWS,
    OPERATOR_BUTTONS,
    formatCryptoAmount,
    formatHistoryLine,
    looksLikeStellarAddress,
    operatorFromReply,
    parseWhatsAppCommand,
    publicSignupUrl,
    type BotAsset,
    type ParsedBotCommand,
} from '@/lib/whatsapp-commands';
import {
    extractWhatsAppMessages,
    extractWhatsAppStatuses,
    inboundCommandText,
    type WhatsAppInboundMessage,
    type WhatsAppWebhookPayload,
} from '@/lib/whatsapp-webhook';
import { isValidZambianPhone } from '@/lib/phone';
import {
    freshSession,
    idleSession,
    isCancelText,
    type WhatsAppSession,
} from '@/lib/whatsapp-session';
import { hashWhatsAppPin, normalizeWhatsAppPin, verifyWhatsAppPinHash } from '@/lib/whatsapp-pin';
import { isValidEmail, parseStellarAmount, parseZmwAmount } from '@/lib/whatsapp-amount';
import { friendlyWhatsAppError, logWhatsAppDiagnostic } from '@/lib/whatsapp-errors';

export type { BotAsset };

export type BotUser = {
    id: string;
    fullName: string | null;
    walletPublic: string;
    phoneNumber: string | null;
    countryCode: string | null;
    suspended: boolean;
    hasPin: boolean;
    canSign: boolean;
    hasBackup: boolean;
};

export type PendingClaim = {
    amount: number;
    asset: string;
    claimToken: string;
    senderName: string | null;
};

export type BotTx = {
    type: string;
    asset: string | null;
    amount: number;
    status: string;
    createdAt: string;
};

export type BotBalances = {
    usdc: string;
    xlm: string;
    usdcZmw: string;
    xlmZmw: string;
    zmwTotal: string;
};

export type BotRates = {
    usdcBuy: number;
    usdcSell: number;
    xlmBuy: number;
    xlmSell: number;
};

export type PinVerifyResult =
    | { ok: true }
    | { ok: false; reason: 'missing' | 'locked' | 'invalid'; retryAfterSec?: number; remaining?: number };

export type WhatsAppBotDeps = {
    claimMessageId: (messageId: string, fromPhone: string) => Promise<boolean>;
    findUserByPhone: (fromPhone: string) => Promise<BotUser | null>;
    findPendingClaims: (fromPhone: string) => Promise<PendingClaim[]>;
    getBalances: (walletPublic: string) => Promise<BotBalances>;
    getRecentTransactions: (userId: string, limit: number) => Promise<BotTx[]>;
    getPayLink: (userId: string) => Promise<{ payUrl: string; walletPublic: string | null }>;
    getRates: () => Promise<BotRates>;
    quoteSellZmw: (amount: number, asset: BotAsset) => Promise<number>;
    quoteSwap: (amount: number, from: BotAsset, to: BotAsset) => Promise<number>;
    quoteBuyZmw: (amountCrypto: number, asset: BotAsset) => Promise<number>;
    createMoneyRequest: (opts: {
        requesterId: string;
        amount: number;
        asset: BotAsset;
        payerPhone?: string;
        note?: string;
    }) => Promise<{ payUrl: string }>;
    getSession: (phone: string) => Promise<WhatsAppSession>;
    setSession: (phone: string, session: WhatsAppSession) => Promise<void>;
    sendText: (to: string, body: string) => Promise<boolean>;
    sendButtons: (to: string, body: string, buttons: { id: string; title: string }[]) => Promise<boolean>;
    sendList: (
        to: string,
        body: string,
        button: string,
        rows: { id: string; title: string; description?: string }[]
    ) => Promise<boolean>;
    markRead: (messageId: string) => Promise<boolean>;
    checkRateLimit?: (phone: string) => Promise<boolean>;
    setPin: (userId: string, pin: string) => Promise<void>;
    verifyPin: (userId: string, pin: string) => Promise<PinVerifyResult>;
    enableSigningWithPassword: (userId: string, password: string) => Promise<void>;
    executeSend: (opts: {
        userId: string;
        amount: number;
        asset: BotAsset;
        phone?: string;
        address?: string;
    }) => Promise<{ txHash: string; claimUrl?: string; pendingClaim?: boolean }>;
    executeCashout: (opts: {
        userId: string;
        amount: number;
        asset: BotAsset;
        phone: string;
        operator: 'mtn' | 'airtel' | 'zamtel';
    }) => Promise<{ message: string; txHash?: string }>;
    executeSwap: (opts: {
        userId: string;
        amount: number;
        from: BotAsset;
        to: BotAsset;
    }) => Promise<{ message: string; txHash?: string }>;
    executeBuy: (opts: {
        userId: string;
        amountZmw: number;
        phone: string;
        operator: 'mtn' | 'airtel' | 'zamtel';
        asset: BotAsset;
    }) => Promise<{ message: string; reference: string }>;
    claimPending: (userId: string) => Promise<number>;
    startSignupOtp: (email: string) => Promise<{ signupId: string }>;
    verifySignupOtp: (signupId: string, code: string) => Promise<void>;
    createAccount: (opts: {
        phone: string;
        fullName: string;
        email: string;
        pin: string;
    }) => Promise<{ userId: string; claimed: number }>;
    canSignupEmail: (email: string) => Promise<boolean>;
    withPhoneLock?: <T>(phone: string, fn: () => Promise<T>) => Promise<T | 'busy'>;
};

const CANCEL_HINT = 'Send *cancel* or *menu* to stop.';

function firstName(user: BotUser): string {
    const name = user.fullName?.trim();
    if (!name) return 'there';
    return name.split(/\s+/)[0] || 'there';
}

async function sendMenu(deps: WhatsAppBotDeps, to: string, user: BotUser | null): Promise<void> {
    const hello = user
        ? `Hi ${firstName(user)} — you can send, buy, cash out, swap, and claim right here in WhatsApp. Money moves only after you confirm and enter your PIN.`
        : `Hi — Stepay is a USDC wallet for Zambia. Sign up here, or claim money waiting for this number.`;
    const listed = await deps.sendList(to, hello, 'Open menu', [...MENU_LIST_ROWS]);
    if (!listed) {
        await deps.sendButtons(to, hello, [
            { id: 'menu_balance', title: 'Balance' },
            { id: 'menu_send', title: 'Send' },
            { id: 'menu_buy', title: 'Buy' },
        ]);
    }
}

async function requirePinReady(deps: WhatsAppBotDeps, to: string, user: BotUser): Promise<boolean> {
    if (!user.hasPin) {
        await deps.setSession(to, freshSession('pin', 'set'));
        await deps.sendText(to, `Set a 4–6 digit WhatsApp PIN first. Reply with the PIN now.\n${CANCEL_HINT}`);
        return false;
    }
    if (!user.canSign) {
        if (user.hasBackup) {
            await deps.setSession(to, freshSession('enable_sign', 'password'));
            await deps.sendText(
                to,
                `To move money in WhatsApp, unlock your cloud wallet once with your Stepay account password. Reply with that password.\n${CANCEL_HINT}`
            );
            return false;
        }
        await deps.sendText(
            to,
            'This wallet only lives in your browser, so WhatsApp cannot sign yet. Open https://stepay.pro, turn on cloud backup, then send *pin* here.'
        );
        return false;
    }
    return true;
}

async function askPin(deps: WhatsAppBotDeps, to: string, session: WhatsAppSession, summary: string): Promise<void> {
    await deps.setSession(to, { ...session, step: 'pin', expiresAt: Date.now() + 8 * 60 * 1000 });
    await deps.sendButtons(to, `${summary}\n\nReply with your WhatsApp PIN to confirm. ${CANCEL_HINT}`, [
        { id: 'cancel', title: 'Cancel' },
    ]);
}

async function handlePinFailure(deps: WhatsAppBotDeps, to: string, result: PinVerifyResult): Promise<void> {
    if (result.ok) return;
    if (result.reason === 'locked') {
        const mins = Math.ceil((result.retryAfterSec ?? 900) / 60);
        await deps.sendText(to, `Too many incorrect PINs. Try again in about ${mins} minute${mins === 1 ? '' : 's'}.`);
        return;
    }
    if (result.reason === 'missing') {
        await deps.sendText(to, 'No WhatsApp PIN is set. Send *pin* to create one.');
        return;
    }
    await deps.sendText(to, `Incorrect PIN. ${result.remaining ?? 0} attempt${result.remaining === 1 ? '' : 's'} left.`);
}

async function consumeSession(deps: WhatsAppBotDeps, to: string): Promise<void> {
    await deps.setSession(to, idleSession());
}

async function executeConfirmed(
    deps: WhatsAppBotDeps,
    to: string,
    user: BotUser,
    session: WhatsAppSession
): Promise<void> {
    const p = session.params;
    await consumeSession(deps, to);
    try {
        if (session.flow === 'send') {
            const result = await deps.executeSend({
                userId: user.id,
                amount: Number(p.amount),
                asset: (p.asset as BotAsset) || 'usdc',
                phone: p.phone,
                address: p.address,
            });
            if (result.pendingClaim && result.claimUrl) {
                await deps.sendText(
                    to,
                    `Sent ${p.amount} ${(p.asset || 'usdc').toUpperCase()}. They are not on Stepay yet — claim link:\n${result.claimUrl}`
                );
            } else {
                await deps.sendText(to, `Sent ${p.amount} ${(p.asset || 'usdc').toUpperCase()}. Ref: ${result.txHash.slice(0, 12)}`);
            }
            return;
        }
        if (session.flow === 'cashout') {
            const result = await deps.executeCashout({
                userId: user.id,
                amount: Number(p.amount),
                asset: (p.asset as BotAsset) || 'usdc',
                phone: p.phone || user.phoneNumber || to,
                operator: (p.operator as 'mtn' | 'airtel' | 'zamtel') || 'mtn',
            });
            await deps.sendText(to, result.message);
            return;
        }
        if (session.flow === 'swap') {
            const result = await deps.executeSwap({
                userId: user.id,
                amount: Number(p.amount),
                from: (p.from as BotAsset) || 'usdc',
                to: (p.to as BotAsset) || 'xlm',
            });
            await deps.sendText(to, result.message);
            return;
        }
        if (session.flow === 'claim') {
            const claimed = await deps.claimPending(user.id);
            await deps.sendText(
                to,
                claimed ? `Claimed ${claimed} transfer${claimed === 1 ? '' : 's'} into your wallet.` : 'No pending transfers to claim.'
            );
        }
    } catch (err) {
        logWhatsAppDiagnostic('execute', err, { flow: session.flow });
        await deps.sendText(to, friendlyWhatsAppError(err));
    }
}

async function continueSend(deps: WhatsAppBotDeps, to: string, user: BotUser, session: WhatsAppSession, text: string): Promise<void> {
    const params = { ...session.params };
    if (session.step === 'asset') {
        const asset = text.toLowerCase().includes('xlm') || text === 'asset_xlm' ? 'xlm' : text.toLowerCase().includes('usdc') || text === 'asset_usdc' ? 'usdc' : null;
        if (!asset) {
            await deps.sendButtons(to, 'Send USDC or XLM?', [
                { id: 'asset_usdc', title: 'USDC' },
                { id: 'asset_xlm', title: 'XLM' },
            ]);
            return;
        }
        params.asset = asset;
        await deps.setSession(to, freshSession('send', 'recipient', params));
        await deps.sendText(to, `Who should receive the ${asset.toUpperCase()}? Reply with a phone number or Stellar G... address.\n${CANCEL_HINT}`);
        return;
    }
    if (session.step === 'recipient') {
        if (looksLikeStellarAddress(text)) params.address = text.trim().toUpperCase();
        else if (text.replace(/\D/g, '').length >= 9) params.phone = text.trim();
        else {
            await deps.sendText(to, 'Enter a valid phone number or Stellar address starting with G.');
            return;
        }
        await deps.setSession(to, freshSession('send', 'amount', params));
        await deps.sendText(to, `How much ${ (params.asset || 'usdc').toUpperCase() }?\n${CANCEL_HINT}`);
        return;
    }
    if (session.step === 'amount') {
        const asset = (params.asset as BotAsset) || 'usdc';
        const amount = parseStellarAmount(text, asset);
        if (amount == null) {
            await deps.sendText(to, asset === 'usdc' ? 'Enter a valid USDC amount (minimum 1, max 7 decimals).' : 'Enter a valid XLM amount (minimum 0.1, max 7 decimals).');
            return;
        }
        params.amount = String(amount);
        const rates = await deps.getRates();
        const zmw = (amount * (asset === 'usdc' ? rates.usdcSell : rates.xlmSell)).toFixed(2);
        const dest = params.address || params.phone || '';
        await askPin(
            deps,
            to,
            freshSession('send', 'pin', params),
            `*Confirm send*\n${formatCryptoAmount(amount, asset)} ${asset.toUpperCase()} → ${dest}\nApprox. ZMW ${zmw}\nNetwork fee is paid in XLM from your wallet.`
        );
        return;
    }
    if (session.step === 'confirm') {
        if (/^(yes|confirm|ok|y)$/i.test(text) || text === 'confirm_yes') {
            await askPin(deps, to, session, 'Enter your WhatsApp PIN to send.');
            return;
        }
    }
}

async function continueCashout(deps: WhatsAppBotDeps, to: string, user: BotUser, session: WhatsAppSession, text: string): Promise<void> {
    const params = { ...session.params };
    if (session.step === 'amount') {
        const assetForAmount = (params.asset as BotAsset) || 'usdc';
        const amount = parseStellarAmount(text, assetForAmount);
        if (amount == null) {
            await deps.sendText(to, 'Enter a valid USDC or XLM amount to cash out.');
            return;
        }
        params.amount = String(amount);
        params.asset = params.asset || 'usdc';
        await deps.setSession(to, freshSession('cashout', 'operator', params));
        await deps.sendButtons(to, 'Which mobile money network?', [...OPERATOR_BUTTONS]);
        return;
    }
    if (session.step === 'operator') {
        const op = operatorFromReply(text);
        if (!op) {
            await deps.sendButtons(to, 'Pick MTN, Airtel, or Zamtel.', [...OPERATOR_BUTTONS]);
            return;
        }
        params.operator = op;
        await deps.setSession(to, freshSession('cashout', 'phone', params));
        await deps.sendText(to, `Mobile money number for the payout? Reply with the number, or *me* to use this WhatsApp number.\n${CANCEL_HINT}`);
        return;
    }
    if (session.step === 'phone') {
        const phone = /^me$/i.test(text) ? user.phoneNumber || to : text;
        if (phone.replace(/\D/g, '').length < 9) {
            await deps.sendText(to, 'Enter a valid mobile money number.');
            return;
        }
        params.phone = phone;
        const amount = Number(params.amount);
        const asset = (params.asset as BotAsset) || 'usdc';
        const zmw = await deps.quoteSellZmw(amount, asset);
        await askPin(
            deps,
            to,
            freshSession('cashout', 'pin', params),
            `*Confirm cash out*\n${formatCryptoAmount(amount, asset)} ${asset.toUpperCase()} → ZMW ${zmw.toFixed(2)}\n${params.operator?.toUpperCase()} ${params.phone}`
        );
    }
}

async function continueBuy(deps: WhatsAppBotDeps, to: string, user: BotUser, session: WhatsAppSession, text: string): Promise<void> {
    const params = { ...session.params };
    if (session.step === 'amount') {
        const wantsCrypto = /usdc|xlm/i.test(text);
        const amount = wantsCrypto
            ? parseStellarAmount(text.replace(/usdc|xlm/gi, '').trim(), /xlm/i.test(text) ? 'xlm' : 'usdc')
            : parseZmwAmount(text);
        if (amount == null) {
            await deps.sendText(to, 'Enter the ZMW amount to pay, e.g. 50. Or *10 usdc* to buy 10 USDC.');
            return;
        }
        const wantsUsdc = /usdc/i.test(text);
        params.asset = wantsUsdc || /xlm/i.test(text) ? (/xlm/i.test(text) ? 'xlm' : 'usdc') : params.asset || 'usdc';
        if (wantsUsdc || /xlm/i.test(text)) {
            const zmw = await deps.quoteBuyZmw(amount, params.asset as BotAsset);
            params.amountZmw = String(Math.ceil(zmw * 100) / 100);
            params.crypto = String(amount);
        } else {
            params.amountZmw = String(amount);
        }
        await deps.setSession(to, freshSession('buy', 'operator', params));
        await deps.sendButtons(to, `Pay ZMW ${params.amountZmw} with which network?`, [...OPERATOR_BUTTONS]);
        return;
    }
    if (session.step === 'operator') {
        const op = operatorFromReply(text);
        if (!op) {
            await deps.sendButtons(to, 'Pick MTN, Airtel, or Zamtel.', [...OPERATOR_BUTTONS]);
            return;
        }
        params.operator = op;
        await deps.setSession(to, freshSession('buy', 'phone', params));
        await deps.sendText(to, `Mobile money number to charge? Reply with the number, or *me* for this WhatsApp number.\n${CANCEL_HINT}`);
        return;
    }
    if (session.step === 'phone') {
        const phone = /^me$/i.test(text) ? user.phoneNumber || to : text;
        if (phone.replace(/\D/g, '').length < 9) {
            await deps.sendText(to, 'Enter a valid mobile money number.');
            return;
        }
        params.phone = phone;
        await deps.setSession(to, freshSession('buy', 'confirm', params));
        await deps.sendButtons(
            to,
            `*Confirm deposit*\nPay ZMW ${params.amountZmw} from ${params.operator?.toUpperCase()} ${phone}\nYou receive ${(params.asset || 'usdc').toUpperCase()} after approval.`,
            [
                { id: 'confirm_yes', title: 'Confirm' },
                { id: 'cancel', title: 'Cancel' },
            ]
        );
        return;
    }
    if (session.step === 'confirm' && (/^(yes|confirm|ok)$/i.test(text) || text === 'confirm_yes')) {
        await consumeSession(deps, to);
        try {
            const result = await deps.executeBuy({
                userId: user.id,
                amountZmw: Number(params.amountZmw),
                phone: params.phone || user.phoneNumber || to,
                operator: (params.operator as 'mtn' | 'airtel' | 'zamtel') || 'mtn',
                asset: (params.asset as BotAsset) || 'usdc',
            });
            await deps.sendText(to, `${result.message}\nRef: ${result.reference}`);
        } catch (err) {
            logWhatsAppDiagnostic('buy-confirm', err);
            await deps.sendText(to, friendlyWhatsAppError(err));
        }
    }
}

async function continueSwap(deps: WhatsAppBotDeps, to: string, session: WhatsAppSession, text: string): Promise<void> {
    const params = { ...session.params };
    if (session.step === 'from') {
        const from = text.toLowerCase().includes('xlm') || text === 'asset_xlm' ? 'xlm' : text.toLowerCase().includes('usdc') || text === 'asset_usdc' ? 'usdc' : null;
        if (!from) {
            await deps.sendButtons(to, 'Swap from USDC or XLM?', [
                { id: 'asset_usdc', title: 'USDC' },
                { id: 'asset_xlm', title: 'XLM' },
            ]);
            return;
        }
        params.from = from;
        params.to = from === 'usdc' ? 'xlm' : 'usdc';
        await deps.setSession(to, freshSession('swap', 'amount', params));
        await deps.sendText(to, `How much ${from.toUpperCase()} should I swap to ${params.to.toUpperCase()}?\n${CANCEL_HINT}`);
        return;
    }
    if (session.step === 'amount') {
        const amount = parseStellarAmount(text, (params.from as BotAsset) || 'usdc');
        if (amount == null) {
            await deps.sendText(to, 'Enter a valid amount.');
            return;
        }
        params.amount = String(amount);
        const toAmount = await deps.quoteSwap(amount, params.from as BotAsset, params.to as BotAsset);
        params.toAmount = String(toAmount);
        await askPin(
            deps,
            to,
            freshSession('swap', 'pin', params),
            `*Confirm swap*\n${formatCryptoAmount(amount, params.from || 'usdc')} ${(params.from || 'usdc').toUpperCase()} → ~${formatCryptoAmount(toAmount, params.to || 'xlm')} ${(params.to || 'xlm').toUpperCase()}`
        );
    }
}

async function continueOnboard(deps: WhatsAppBotDeps, to: string, session: WhatsAppSession, text: string): Promise<void> {
    const params = { ...session.params };
    if (session.step === 'name') {
        if (text.trim().length < 2) {
            await deps.sendText(to, 'Please send your full name.');
            return;
        }
        params.name = text.trim().slice(0, 80);
        await deps.setSession(to, freshSession('onboard', 'email', params));
        await deps.sendText(to, `Thanks ${params.name.split(' ')[0]}. What email should we use for your Stepay account?\n${CANCEL_HINT}`);
        return;
    }
    if (session.step === 'email') {
        if (!isValidEmail(text)) {
            await deps.sendText(to, 'Enter a valid email address.');
            return;
        }
        const allowed = await deps.canSignupEmail(text.trim());
        if (!allowed) {
            await deps.setSession(to, idleSession());
            await deps.sendText(
                to,
                `Stepay is in closed beta. Join the waitlist or use your invite email at ${publicSignupUrl()}.`
            );
            return;
        }
        params.email = text.trim();
        const started = await deps.startSignupOtp(params.email);
        params.signupId = started.signupId;
        await deps.setSession(to, freshSession('onboard', 'otp', params));
        await deps.sendText(to, `I sent a 6-digit code to ${params.email}. Reply with that code.\n${CANCEL_HINT}`);
        return;
    }
    if (session.step === 'otp') {
        try {
            await deps.verifySignupOtp(params.signupId || '', text);
        } catch (err) {
            await deps.sendText(to, err instanceof Error ? err.message : 'Incorrect code.');
            return;
        }
        await deps.setSession(to, freshSession('onboard', 'pin', params));
        await deps.sendText(to, `Email verified. Choose a 4–6 digit WhatsApp PIN. I will not repeat it.\n${CANCEL_HINT}`);
        return;
    }
    if (session.step === 'pin') {
        const pin = normalizeWhatsAppPin(text);
        if (!pin) {
            await deps.sendText(to, 'PIN must be 4–6 digits.');
            return;
        }
        params.pinSet = '1';
        const pinHash = await hashWhatsAppPin(pin);
        await deps.setSession(to, freshSession('onboard', 'pin_confirm', { ...params, pinHash }));
        await deps.sendText(to, 'Enter the same PIN again to confirm.');
        return;
    }
    if (session.step === 'pin_confirm') {
        const confirmPin = normalizeWhatsAppPin(text);
        const matches = confirmPin && params.pinHash ? await verifyWhatsAppPinHash(confirmPin, params.pinHash) : false;
        if (!matches || !confirmPin) {
            await deps.setSession(to, freshSession('onboard', 'pin', { name: params.name, email: params.email, signupId: params.signupId }));
            await deps.sendText(to, 'PINs did not match. Choose a 4–6 digit PIN again.');
            return;
        }
        await consumeSession(deps, to);
        try {
            const created = await deps.createAccount({
                phone: to,
                fullName: params.name || 'Stepay user',
                email: params.email || '',
                pin: confirmPin,
            });
            const claimed =
                created.claimed > 0
                    ? `\nClaimed ${created.claimed} pending transfer${created.claimed === 1 ? '' : 's'} into your new wallet.`
                    : '';
            await deps.sendText(to, `Your Stepay wallet is ready.${claimed}\nSend *menu* to get started.`);
        } catch (err) {
            logWhatsAppDiagnostic('signup', err);
            await deps.sendText(to, friendlyWhatsAppError(err));
        }
    }
}

async function continuePinFlow(deps: WhatsAppBotDeps, to: string, user: BotUser, session: WhatsAppSession, text: string): Promise<void> {
    if (session.step === 'set' || session.step === 'new') {
        const pin = normalizeWhatsAppPin(text);
        if (!pin) {
            await deps.sendText(to, 'PIN must be 4–6 digits.');
            return;
        }
        const pinHash = await hashWhatsAppPin(pin);
        await deps.setSession(to, freshSession('pin', 'confirm_new', { pinHash }));
        await deps.sendText(to, 'Enter the same PIN again.');
        return;
    }
    if (session.step === 'confirm_new') {
        const confirmPin = normalizeWhatsAppPin(text);
        const matches = confirmPin && session.params.pinHash
            ? await verifyWhatsAppPinHash(confirmPin, session.params.pinHash)
            : false;
        if (!matches || !confirmPin) {
            await deps.setSession(to, freshSession('pin', 'new'));
            await deps.sendText(to, 'PINs did not match. Enter a new 4–6 digit PIN.');
            return;
        }
        await deps.setPin(user.id, confirmPin);
        await deps.setSession(to, idleSession());
        await deps.sendText(to, 'WhatsApp PIN saved. You can send, cash out, and swap from this chat.');
        return;
    }
    if (session.step === 'current') {
        const pin = normalizeWhatsAppPin(text);
        if (!pin) {
            await deps.sendText(to, 'Enter your current 4–6 digit PIN.');
            return;
        }
        const check = await deps.verifyPin(user.id, pin);
        if (!check.ok) {
            await handlePinFailure(deps, to, check);
            return;
        }
        await deps.setSession(to, freshSession('pin', 'new'));
        await deps.sendText(to, 'Enter a new 4–6 digit PIN.');
    }
}

async function handleRegistered(
    deps: WhatsAppBotDeps,
    to: string,
    user: BotUser,
    text: string,
    session: WhatsAppSession
): Promise<void> {
    if (user.suspended) {
        await deps.sendText(to, 'This Stepay account is suspended. Contact support if you need help.');
        return;
    }

    if (isCancelText(text) || text === 'cancel') {
        await deps.setSession(to, idleSession());
        await sendMenu(deps, to, user);
        return;
    }

    if (session.flow !== 'idle') {
        if (session.step === 'pin' && (session.flow === 'send' || session.flow === 'cashout' || session.flow === 'swap' || session.flow === 'claim')) {
            const pin = normalizeWhatsAppPin(text);
            if (!pin) {
                await deps.sendText(to, 'Enter your 4–6 digit WhatsApp PIN.');
                return;
            }
            const check = await deps.verifyPin(user.id, pin);
            if (!check.ok) {
                await handlePinFailure(deps, to, check);
                return;
            }
            await executeConfirmed(deps, to, user, session);
            return;
        }
        if (session.flow === 'send') return continueSend(deps, to, user, session, text);
        if (session.flow === 'cashout') return continueCashout(deps, to, user, session, text);
        if (session.flow === 'buy') return continueBuy(deps, to, user, session, text);
        if (session.flow === 'swap') return continueSwap(deps, to, session, text);
        if (session.flow === 'pin') return continuePinFlow(deps, to, user, session, text);
        if (session.flow === 'enable_sign' && session.step === 'password') {
            try {
                await deps.enableSigningWithPassword(user.id, text);
                await deps.setSession(to, idleSession());
                await deps.sendText(to, 'WhatsApp signing is enabled. Send *menu* and try the payment again.');
            } catch (err) {
                await deps.sendText(to, err instanceof Error ? err.message : 'Could not unlock the wallet.');
            }
            return;
        }
        if (session.flow === 'request') {
            const cmd = parseWhatsAppCommand(text.startsWith('request') ? text : `request ${text}`);
            await startRequest(deps, to, user, cmd);
            return;
        }
    }

    const cmd = parseWhatsAppCommand(text);
    await startCommand(deps, to, user, cmd);
}

async function startRequest(deps: WhatsAppBotDeps, to: string, user: BotUser, cmd: ParsedBotCommand): Promise<void> {
    const asset = cmd.asset ?? 'usdc';
    if (cmd.amount == null || !cmd.phone) {
        await deps.setSession(to, freshSession('request', 'details'));
        await deps.sendText(to, `Reply with amount and phone, e.g. *10 0971234567 lunch*.\n${CANCEL_HINT}`);
        return;
    }
    if (parseStellarAmount(cmd.amount, asset) == null) {
        await deps.sendText(to, asset === 'usdc' ? 'Minimum request is 1 USDC.' : 'Minimum request is 0.1 XLM.');
        return;
    }
    const created = await deps.createMoneyRequest({
        requesterId: user.id,
        amount: cmd.amount,
        asset,
        payerPhone: isValidZambianPhone(cmd.phone) ? cmd.phone : undefined,
        note: cmd.note,
    });
    await deps.setSession(to, idleSession());
    await deps.sendText(to, `Request created for ${formatCryptoAmount(cmd.amount, asset)} ${asset.toUpperCase()}.\n${created.payUrl}`);
}

async function startCommand(deps: WhatsAppBotDeps, to: string, user: BotUser, cmd: ParsedBotCommand): Promise<void> {
    switch (cmd.name) {
        case 'menu':
        case 'cancel':
            await deps.setSession(to, idleSession());
            await sendMenu(deps, to, user);
            return;
        case 'balance': {
            const bal = await deps.getBalances(user.walletPublic);
            await deps.sendText(
                to,
                [
                    `*${firstName(user)}'s Stepay wallet*`,
                    `USDC: ${formatCryptoAmount(Number(bal.usdc), 'usdc')}  (~ZMW ${bal.usdcZmw})`,
                    `XLM: ${formatCryptoAmount(Number(bal.xlm), 'xlm')}  (~ZMW ${bal.xlmZmw})`,
                    `Approx. total: ZMW ${bal.zmwTotal}`,
                ].join('\n')
            );
            return;
        }
        case 'history': {
            const txs = await deps.getRecentTransactions(user.id, 5);
            if (!txs.length) {
                await deps.sendText(to, 'No transactions yet. Send *receive* to share your pay link.');
                return;
            }
            await deps.sendText(to, ['*Recent activity*', ...txs.map((tx) => formatHistoryLine(tx))].join('\n'));
            return;
        }
        case 'receive': {
            const link = await deps.getPayLink(user.id);
            await deps.sendText(
                to,
                `*Receive on Stepay*\nPay link: ${link.payUrl}\nStellar address: ${link.walletPublic || user.walletPublic}`
            );
            return;
        }
        case 'rates': {
            const rates = await deps.getRates();
            await deps.sendText(
                to,
                `*Stepay rates (ZMW)*\nUSDC buy: ${rates.usdcBuy.toFixed(4)}  ·  sell: ${rates.usdcSell.toFixed(4)}\nXLM buy: ${rates.xlmBuy.toFixed(4)}  ·  sell: ${rates.xlmSell.toFixed(4)}`
            );
            return;
        }
        case 'request':
            await startRequest(deps, to, user, cmd);
            return;
        case 'send': {
            if (!(await requirePinReady(deps, to, user))) return;
            const params: Record<string, string> = {};
            if (cmd.asset) params.asset = cmd.asset;
            if (cmd.amount != null) params.amount = String(cmd.amount);
            if (cmd.phone) params.phone = cmd.phone;
            if (cmd.address) params.address = cmd.address;
            if (!params.asset && params.amount && (params.phone || params.address)) params.asset = 'usdc';
            if (!params.asset) {
                await deps.setSession(to, freshSession('send', 'asset', params));
                await deps.sendButtons(to, 'Send USDC or XLM?', [
                    { id: 'asset_usdc', title: 'USDC' },
                    { id: 'asset_xlm', title: 'XLM' },
                ]);
                return;
            }
            if (!params.phone && !params.address) {
                await deps.setSession(to, freshSession('send', 'recipient', params));
                await deps.sendText(to, 'Who should receive it? Phone number or Stellar G... address.');
                return;
            }
            if (!params.amount) {
                await deps.setSession(to, freshSession('send', 'amount', params));
                await deps.sendText(to, `How much ${params.asset.toUpperCase()}?`);
                return;
            }
            await continueSend(deps, to, user, freshSession('send', 'amount', { ...params, amount: '' }), params.amount);
            return;
        }
        case 'cashout': {
            if (!(await requirePinReady(deps, to, user))) return;
            const params: Record<string, string> = { asset: cmd.asset || 'usdc' };
            if (cmd.amount != null) {
                await continueCashout(deps, to, user, freshSession('cashout', 'amount', params), String(cmd.amount));
                return;
            }
            await deps.setSession(to, freshSession('cashout', 'amount', params));
            await deps.sendText(to, `How much ${params.asset.toUpperCase()} do you want to cash out?\n${CANCEL_HINT}`);
            return;
        }
        case 'buy': {
            const params: Record<string, string> = { asset: cmd.asset || 'usdc' };
            if (cmd.amount != null) {
                await continueBuy(deps, to, user, freshSession('buy', 'amount', params), `${cmd.amount}${cmd.asset ? ` ${cmd.asset}` : ''}`);
                return;
            }
            await deps.setSession(to, freshSession('buy', 'amount', params));
            await deps.sendText(to, `How much do you want to deposit? Reply with ZMW (e.g. 50) or *10 usdc*.\n${CANCEL_HINT}`);
            return;
        }
        case 'swap': {
            if (!(await requirePinReady(deps, to, user))) return;
            if (cmd.fromAsset && cmd.amount != null) {
                const params = { from: cmd.fromAsset, to: cmd.fromAsset === 'usdc' ? 'xlm' : 'usdc' };
                await continueSwap(deps, to, freshSession('swap', 'amount', params), String(cmd.amount));
                return;
            }
            await deps.setSession(to, freshSession('swap', 'from'));
            await deps.sendButtons(to, 'Swap from USDC or XLM?', [
                { id: 'asset_usdc', title: 'USDC' },
                { id: 'asset_xlm', title: 'XLM' },
            ]);
            return;
        }
        case 'claim': {
            const claims = await deps.findPendingClaims(to);
            if (!claims.length) {
                await deps.sendText(to, 'No pending transfers for this number.');
                return;
            }
            if (!(await requirePinReady(deps, to, user))) return;
            await askPin(
                deps,
                to,
                freshSession('claim', 'pin'),
                `Claim ${claims.length} pending transfer${claims.length === 1 ? '' : 's'} into your wallet?`
            );
            return;
        }
        case 'pin': {
            if (user.hasPin) {
                await deps.setSession(to, freshSession('pin', 'current'));
                await deps.sendText(to, `Enter your current WhatsApp PIN to change it.\n${CANCEL_HINT}`);
            } else {
                await deps.setSession(to, freshSession('pin', 'set'));
                await deps.sendText(to, `Choose a 4–6 digit WhatsApp PIN. I will not repeat it.\n${CANCEL_HINT}`);
            }
            return;
        }
        default:
            await deps.sendText(to, 'Send *menu* for options: balance, send, buy, cashout, swap, request, receive, claim, pin.');
    }
}

async function handleUnregistered(deps: WhatsAppBotDeps, to: string, text: string, session: WhatsAppSession): Promise<void> {
    if (isCancelText(text)) {
        await deps.setSession(to, idleSession());
    }
    if (session.flow === 'onboard' && !isCancelText(text)) {
        await continueOnboard(deps, to, session, text);
        return;
    }

    const cmd = parseWhatsAppCommand(text);
    const claims = await deps.findPendingClaims(to);
    if (cmd.name === 'start' || text === 'menu_start') {
        await deps.setSession(to, freshSession('onboard', 'name'));
        await deps.sendText(to, `Let's create your Stepay wallet. What is your full name?\n${CANCEL_HINT}`);
        return;
    }

    const claimLines = claims
        .slice(0, 5)
        .map((c) => `• ${(c.senderName || 'Someone').trim()} sent ${formatCryptoAmount(c.amount, c.asset)} ${c.asset.toUpperCase()}`)
        .join('\n');

    const intro = claims.length
        ? `You have money waiting on Stepay:\n${claimLines}\n\nSign up in this chat and I will claim it for you.`
        : `Hi — Stepay is a stablecoin wallet for USDC on Stellar, with mobile money in Zambia.`;

    await deps.sendButtons(to, `${intro}\n\nTap Sign up to create your wallet here.`, [
        { id: 'menu_start', title: 'Sign up' },
        { id: 'menu_help', title: 'Help' },
    ]);
}

export async function handleWhatsAppInboundMessage(
    msg: WhatsAppInboundMessage,
    deps: WhatsAppBotDeps
): Promise<'ignored' | 'duplicate' | 'handled'> {
    const messageId = msg.id?.trim();
    const from = msg.from?.trim();
    if (!messageId || !from) return 'ignored';

    const claimed = await deps.claimMessageId(messageId, from);
    if (!claimed) return 'duplicate';

    const run = async (): Promise<'handled'> => {
        try {
            await deps.markRead(messageId);
        } catch {
            // non-fatal
        }

        if (deps.checkRateLimit) {
            const allowed = await deps.checkRateLimit(from);
            if (!allowed) {
                await deps.sendText(from, 'Please wait a moment before sending more commands.');
                return 'handled';
            }
        }

        if (msg.type !== 'text' && msg.type !== 'interactive') {
            await deps.sendText(from, 'I can only read text and menu taps. Send *menu* to continue.');
            return 'handled';
        }

        const text = inboundCommandText(msg);
        if (!text) {
            await deps.sendText(from, 'Send *menu* to see what I can do.');
            return 'handled';
        }

        try {
            const session = await deps.getSession(from);
            const user = await deps.findUserByPhone(from);
            if (!user) {
                await handleUnregistered(deps, from, text, session);
                return 'handled';
            }
            await handleRegistered(deps, from, user, text, session);
            return 'handled';
        } catch (err) {
            logWhatsAppDiagnostic('handler', err, { from });
            try {
                await deps.setSession(from, idleSession());
                await deps.sendText(from, 'Something went wrong. Please try again, or send *menu*.');
            } catch {
                // ignore
            }
            return 'handled';
        }
    };

    if (deps.withPhoneLock) {
        const result = await deps.withPhoneLock(from, run);
        if (result === 'busy') {
            await deps.sendText(from, 'Still processing your last message. Please wait a moment.');
            return 'handled';
        }
        return result;
    }

    return run();
}

export async function processWhatsAppWebhookPayload(
    payload: WhatsAppWebhookPayload,
    deps: WhatsAppBotDeps
): Promise<void> {
    for (const status of extractWhatsAppStatuses(payload)) {
        console.info('[whatsapp] status', status.recipient_id, status.status, status.id);
    }

    for (const msg of extractWhatsAppMessages(payload)) {
        try {
            const result = await handleWhatsAppInboundMessage(msg, deps);
            if (result === 'handled') {
                console.info('[whatsapp] handled', msg.from, msg.type, msg.id);
            } else if (result === 'duplicate') {
                console.info('[whatsapp] duplicate', msg.id);
            }
        } catch (err) {
            console.error('[whatsapp-bot] message error:', err instanceof Error ? err.message : 'unknown');
        }
    }
}
