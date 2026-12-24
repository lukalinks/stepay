import {
    MENU_LIST_ROWS,
    appOrigin,
    cashoutDeepLink,
    claimDeepLink,
    formatCryptoAmount,
    formatHistoryLine,
    parseWhatsAppCommand,
    publicSignupUrl,
    requestDeepLink,
    sendDeepLink,
    type BotAsset,
    type BotSessionState,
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

export type { BotAsset, BotSessionState };

export type BotUser = {
    id: string;
    fullName: string | null;
    walletPublic: string;
    phoneNumber: string | null;
    countryCode: string | null;
    suspended: boolean;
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

export type WhatsAppBotDeps = {
    claimMessageId: (messageId: string, fromPhone: string) => Promise<boolean>;
    findUserByPhone: (fromPhone: string) => Promise<BotUser | null>;
    findPendingClaims: (fromPhone: string) => Promise<PendingClaim[]>;
    getBalances: (walletPublic: string) => Promise<BotBalances>;
    getRecentTransactions: (userId: string, limit: number) => Promise<BotTx[]>;
    getPayLink: (userId: string) => Promise<{ payUrl: string; walletPublic: string | null }>;
    getRates: () => Promise<BotRates>;
    createMoneyRequest: (opts: {
        requesterId: string;
        amount: number;
        asset: BotAsset;
        payerPhone?: string;
        note?: string;
    }) => Promise<{ payUrl: string }>;
    getSession: (phone: string) => Promise<BotSessionState>;
    setSession: (phone: string, state: BotSessionState) => Promise<void>;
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
};

const SESSION_TTL_NOTE = 'Reply with the details, or send *menu* to cancel.';

function firstName(user: BotUser): string {
    const name = user.fullName?.trim();
    if (!name) return 'there';
    return name.split(/\s+/)[0] || 'there';
}

function greetingName(user: BotUser | null): string {
    return user ? firstName(user) : 'there';
}

async function sendMenu(deps: WhatsAppBotDeps, to: string, user: BotUser | null): Promise<void> {
    const hello = user
        ? `Hi ${greetingName(user)} — I'm the Stepay assistant. Check balances, share your pay link, or open the app to send and cash out.`
        : `Hi — Stepay lets you hold USDC, send by phone, and cash out in Zambia.`;
    const listed = await deps.sendList(to, hello, 'Open menu', [...MENU_LIST_ROWS]);
    if (!listed) {
        await deps.sendButtons(to, hello, [
            { id: 'menu_balance', title: 'Balance' },
            { id: 'menu_receive', title: 'Pay link' },
            { id: 'menu_help', title: 'Help' },
        ]);
        await deps.sendText(
            to,
            [
                'Commands:',
                '• *balance* — wallet balances',
                '• *history* — last 5 transactions',
                '• *receive* — your pay link',
                '• *rates* — USDC/ZMW rates',
                '• *request 10 097xxxxxxx* — request money',
                '• *send 10 097xxxxxxx* — open send in the app',
                '• *cashout* — open cash out in the app',
            ].join('\n')
        );
    }
}

async function handleUnregistered(
    deps: WhatsAppBotDeps,
    to: string,
    claims: PendingClaim[]
): Promise<void> {
    if (claims.length) {
        const lines = claims.slice(0, 5).map((c) => {
            const from = c.senderName?.trim() || 'Someone';
            return `• ${from} sent you ${formatCryptoAmount(c.amount, c.asset)} ${c.asset.toUpperCase()}\n  Claim: ${claimDeepLink(c.claimToken)}`;
        });
        const totalHint =
            claims.length === 1
                ? 'You have money waiting on Stepay.'
                : `You have ${claims.length} transfers waiting on Stepay.`;
        await deps.sendText(
            to,
            `${totalHint}\n\n${lines.join('\n\n')}\n\nSign up with this phone number at ${publicSignupUrl()} to claim.`
        );
        return;
    }

    await deps.sendText(
        to,
        `Hi — Stepay is a stablecoin wallet for USDC on Stellar, with mobile money cash-in and cash-out in Zambia.\n\nCreate your account: ${publicSignupUrl()}\n\nIf someone sent you money, use the claim link they shared.`
    );
}

async function handleRegisteredCommand(
    deps: WhatsAppBotDeps,
    to: string,
    user: BotUser,
    cmd: ParsedBotCommand
): Promise<void> {
    if (user.suspended) {
        await deps.sendText(to, 'This Stepay account is suspended. Contact support if you need help.');
        return;
    }

    switch (cmd.name) {
        case 'menu': {
            await deps.setSession(to, 'idle');
            await sendMenu(deps, to, user);
            return;
        }
        case 'balance': {
            await deps.setSession(to, 'idle');
            try {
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
            } catch {
                await deps.sendText(to, 'I could not load live balances just now. Try again in a moment.');
            }
            return;
        }
        case 'history': {
            await deps.setSession(to, 'idle');
            const txs = await deps.getRecentTransactions(user.id, 5);
            if (!txs.length) {
                await deps.sendText(to, 'No transactions yet. Send *receive* to share your pay link.');
                return;
            }
            await deps.sendText(
                to,
                ['*Recent activity*', ...txs.map((tx) => formatHistoryLine(tx)), '', `Full history: ${appOrigin()}/dashboard/transactions`].join(
                    '\n'
                )
            );
            return;
        }
        case 'receive': {
            await deps.setSession(to, 'idle');
            const link = await deps.getPayLink(user.id);
            const wallet = link.walletPublic || user.walletPublic;
            await deps.sendText(
                to,
                [
                    '*Receive on Stepay*',
                    `Pay link: ${link.payUrl}`,
                    wallet ? `Stellar address: ${wallet}` : null,
                    '',
                    'Share the pay link so anyone can pay you in USDC.',
                ]
                    .filter(Boolean)
                    .join('\n')
            );
            return;
        }
        case 'rates': {
            await deps.setSession(to, 'idle');
            try {
                const rates = await deps.getRates();
                await deps.sendText(
                    to,
                    [
                        '*Stepay rates (ZMW)*',
                        `USDC buy: ${rates.usdcBuy.toFixed(4)}  ·  sell: ${rates.usdcSell.toFixed(4)}`,
                        `XLM buy: ${rates.xlmBuy.toFixed(4)}  ·  sell: ${rates.xlmSell.toFixed(4)}`,
                        '',
                        'Buy = ZMW you pay to get crypto. Sell = ZMW you receive when cashing out.',
                    ].join('\n')
                );
            } catch {
                await deps.sendText(to, 'Rates are unavailable right now. Try again shortly.');
            }
            return;
        }
        case 'request': {
            const asset = cmd.asset ?? 'usdc';
            if (cmd.amount == null || !cmd.phone) {
                await deps.setSession(to, 'awaiting_request');
                await deps.sendText(
                    to,
                    `To request money, reply with the amount and phone number.\nExample: *request 10 0971234567 lunch*\n\n${SESSION_TTL_NOTE}\nOr open: ${requestDeepLink({ amount: cmd.amount, phone: cmd.phone, note: cmd.note, asset })}`
                );
                return;
            }
            if (asset === 'usdc' && cmd.amount < 1) {
                await deps.sendText(to, 'Minimum request is 1 USDC.');
                return;
            }
            if (asset === 'xlm' && cmd.amount < 0.1) {
                await deps.sendText(to, 'Minimum request is 0.1 XLM.');
                return;
            }
            try {
                const payerPhone = isValidZambianPhone(cmd.phone) ? cmd.phone : undefined;
                const created = await deps.createMoneyRequest({
                    requesterId: user.id,
                    amount: cmd.amount,
                    asset,
                    payerPhone,
                    note: cmd.note,
                });
                await deps.setSession(to, 'idle');
                const extra = payerPhone
                    ? 'I also notified that number if they are reachable.'
                    : 'Share this link with the payer.';
                await deps.sendText(
                    to,
                    `Request created for ${formatCryptoAmount(cmd.amount, asset)} ${asset.toUpperCase()}.\n${created.payUrl}\n\n${extra}`
                );
            } catch {
                await deps.sendText(
                    to,
                    `I could not create that request here. Open Stepay to finish it:\n${requestDeepLink({
                        amount: cmd.amount,
                        phone: cmd.phone,
                        note: cmd.note,
                        asset,
                    })}`
                );
            }
            return;
        }
        case 'send': {
            const asset = cmd.asset ?? 'usdc';
            if (cmd.amount == null || !cmd.phone) {
                await deps.setSession(to, 'awaiting_send');
                await deps.sendText(
                    to,
                    `Stepay never signs payments from WhatsApp. Reply with amount and phone, e.g. *send 10 0971234567*, then open the app to review and sign with your passkey.\n\n${SESSION_TTL_NOTE}\n${sendDeepLink({ amount: cmd.amount, phone: cmd.phone, asset })}`
                );
                return;
            }
            await deps.setSession(to, 'idle');
            await deps.sendText(
                to,
                `Review and sign this send in Stepay (your wallet keys stay on your device):\n${sendDeepLink({
                    amount: cmd.amount,
                    phone: cmd.phone,
                    asset,
                })}`
            );
            return;
        }
        case 'cashout': {
            const asset = cmd.asset ?? 'usdc';
            if (cmd.amount == null) {
                await deps.setSession(to, 'awaiting_cashout');
                await deps.sendText(
                    to,
                    `Cash out is signed in the Stepay app. Reply with an amount, e.g. *cashout 20*, or open:\n${cashoutDeepLink({ asset })}\n\n${SESSION_TTL_NOTE}`
                );
                return;
            }
            await deps.setSession(to, 'idle');
            await deps.sendText(
                to,
                `Review and sign this cash out in Stepay:\n${cashoutDeepLink({ amount: cmd.amount, asset })}`
            );
            return;
        }
        default: {
            await deps.sendText(
                to,
                `I didn't catch that. Send *menu* for options, or try *balance*, *history*, *receive*, *rates*, *request*, *send*, or *cashout*.`
            );
        }
    }
}

export async function handleWhatsAppInboundMessage(
    msg: WhatsAppInboundMessage,
    deps: WhatsAppBotDeps
): Promise<'ignored' | 'duplicate' | 'handled'> {
    const messageId = msg.id?.trim();
    const from = msg.from?.trim();
    if (!messageId || !from) return 'ignored';
    if (msg.type !== 'text' && msg.type !== 'interactive') return 'ignored';

    const claimed = await deps.claimMessageId(messageId, from);
    if (!claimed) return 'duplicate';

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

    const text = inboundCommandText(msg);
    if (!text) {
        await deps.sendText(from, 'Send *menu* to see what I can do.');
        return 'handled';
    }

    try {
        const user = await deps.findUserByPhone(from);
        if (!user) {
            const claims = await deps.findPendingClaims(from);
            await handleUnregistered(deps, from, claims);
            return 'handled';
        }

        const session = await deps.getSession(from);
        const cmd = parseWhatsAppCommand(text, session);
        await handleRegisteredCommand(deps, from, user, cmd);
        return 'handled';
    } catch (err) {
        console.error('[whatsapp-bot] handler error:', err instanceof Error ? err.message : 'unknown');
        try {
            await deps.sendText(from, 'Something went wrong. Please try again, or open https://stepay.pro');
        } catch {
            // ignore
        }
        return 'handled';
    }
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
