import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    handleWhatsAppInboundMessage,
    processWhatsAppWebhookPayload,
    type BotUser,
    type PendingClaim,
    type WhatsAppBotDeps,
} from './whatsapp-bot';
import { idleSession, type WhatsAppSession } from './whatsapp-session';
import { hashWhatsAppPin, normalizeWhatsAppPin, verifyWhatsAppPinHash } from './whatsapp-pin';
import { decryptWalletVaultBackup, encryptWalletVaultBackup } from './whatsapp-vault';
import { Keypair } from '@stellar/stellar-sdk';

type Sent =
    | { kind: 'text'; to: string; body: string }
    | { kind: 'buttons'; to: string; body: string; buttons: { id: string; title: string }[] }
    | { kind: 'list'; to: string; body: string; rows: { id: string; title: string }[] };

function registeredUser(over: Partial<BotUser> = {}): BotUser {
    return {
        id: 'user-1',
        fullName: 'Luka Yooma',
        walletPublic: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
        phoneNumber: '0971234567',
        countryCode: 'ZM',
        suspended: false,
        hasPin: true,
        canSign: true,
        hasBackup: true,
        ...over,
    };
}

function createMockDeps(opts?: {
    user?: BotUser | null;
    claims?: PendingClaim[];
    pinOk?: boolean;
    pinLocked?: boolean;
    sendError?: string;
    horizonError?: string;
}): {
    deps: WhatsAppBotDeps;
    sent: Sent[];
    sessions: Map<string, WhatsAppSession>;
    actions: string[];
} {
    const sent: Sent[] = [];
    const seen = new Set<string>();
    const sessions = new Map<string, WhatsAppSession>();
    const actions: string[] = [];
    const user = opts?.user === undefined ? registeredUser() : opts.user;
    let pinHash = '';

    const deps: WhatsAppBotDeps = {
        async claimMessageId(messageId) {
            if (seen.has(messageId)) return false;
            seen.add(messageId);
            return true;
        },
        async findUserByPhone() {
            return user;
        },
        async findPendingClaims() {
            return opts?.claims ?? [];
        },
        async getBalances() {
            return { usdc: '25.5', xlm: '10', usdcZmw: '637.50', xlmZmw: '35.00', zmwTotal: '672.50' };
        },
        async getRecentTransactions() {
            return [{ type: 'SEND', asset: 'usdc', amount: 4, status: 'COMPLETED', createdAt: '2026-12-23T08:00:00.000Z' }];
        },
        async getPayLink() {
            return { payUrl: 'https://stepay.pro/pay/abc123', walletPublic: user?.walletPublic ?? null };
        },
        async getRates() {
            return { usdcBuy: 26.1, usdcSell: 25.4, xlmBuy: 3.6, xlmSell: 3.4 };
        },
        async quoteSellZmw(amount) {
            return amount * 25.4;
        },
        async quoteSwap(amount) {
            return amount * 7;
        },
        async quoteBuyZmw(amount) {
            return amount * 26.1;
        },
        async createMoneyRequest(input) {
            actions.push(`request:${input.amount}`);
            return { payUrl: `https://stepay.pro/pay/request/${input.amount}` };
        },
        async getSession(phone) {
            const current = sessions.get(phone);
            if (!current || current.expiresAt < Date.now() || current.flow === 'idle') return idleSession();
            return current;
        },
        async setSession(phone, session) {
            sessions.set(phone, session);
        },
        async sendText(to, body) {
            sent.push({ kind: 'text', to, body });
            return true;
        },
        async sendButtons(to, body, buttons) {
            sent.push({ kind: 'buttons', to, body, buttons });
            return true;
        },
        async sendList(to, body, _button, rows) {
            sent.push({ kind: 'list', to, body, rows });
            return true;
        },
        async markRead() {
            return true;
        },
        async setPin(_userId, pin) {
            pinHash = await hashWhatsAppPin(pin);
            actions.push('pin-set');
        },
        async verifyPin(_userId, pin) {
            if (opts?.pinLocked) return { ok: false, reason: 'locked', retryAfterSec: 600 };
            if (opts?.pinOk === false) return { ok: false, reason: 'invalid', remaining: 3 };
            if (pinHash) {
                const ok = await verifyWhatsAppPinHash(pin, pinHash);
                return ok ? { ok: true } : { ok: false, reason: 'invalid', remaining: 2 };
            }
            return pin === '1234' ? { ok: true } : { ok: false, reason: 'invalid', remaining: 4 };
        },
        async enableSigningWithPassword() {
            actions.push('enable-sign');
        },
        async executeSend(input) {
            if (opts?.sendError) throw new Error(opts.sendError);
            actions.push(`send:${input.amount}:${input.phone || input.address}`);
            return { txHash: 'abc123hashvalue', pendingClaim: input.phone === '0970001112', claimUrl: 'https://stepay.pro/claim/tok' };
        },
        async executeCashout(input) {
            actions.push(`cashout:${input.amount}:${input.operator}`);
            return { message: `Sold ${input.amount} USDC`, txHash: 'sellhash' };
        },
        async executeSwap(input) {
            actions.push(`swap:${input.amount}:${input.from}`);
            return { message: `Swapped ${input.amount}`, txHash: 'swaphash' };
        },
        async executeBuy(input) {
            actions.push(`buy:${input.amountZmw}:${input.operator}`);
            return { message: 'Approve on your phone', reference: 'REF-1' };
        },
        async claimPending() {
            actions.push('claim');
            return 1;
        },
        async startSignupOtp() {
            actions.push('otp');
            return { signupId: 'sig-1' };
        },
        async verifySignupOtp(_id, code) {
            if (code.replace(/\D/g, '') !== '123456') throw new Error('Incorrect verification code.');
        },
        async createAccount(input) {
            actions.push(`signup:${input.email}`);
            return { userId: 'new-user', claimed: 1 };
        },
        async canSignupEmail() {
            return true;
        },
        async withPhoneLock(_phone, fn) {
            return fn();
        },
    };

    return { deps, sent, sessions, actions };
}

function bodies(sent: Sent[]): string {
    return sent.map((s) => s.body).join('\n');
}

async function say(deps: WhatsAppBotDeps, id: string, text: string, from = '260971234567') {
    return handleWhatsAppInboundMessage({ id, from, type: 'text', text: { body: text } }, deps);
}

describe('PIN helpers', () => {
    it('accepts 4-6 digit PINs only', () => {
        assert.equal(normalizeWhatsAppPin('1234'), '1234');
        assert.equal(normalizeWhatsAppPin('123456'), '123456');
        assert.equal(normalizeWhatsAppPin('12'), null);
        assert.equal(normalizeWhatsAppPin('12ab'), null);
    });

    it('hashes and verifies without storing the raw PIN', async () => {
        const hash = await hashWhatsAppPin('4321');
        assert.notEqual(hash, '4321');
        assert.equal(await verifyWhatsAppPinHash('4321', hash), true);
        assert.equal(await verifyWhatsAppPinHash('0000', hash), false);
    });
});

describe('vault backup roundtrip', () => {
    it('encrypts and decrypts a Stellar secret with the same password', () => {
        const pair = Keypair.random();
        const vault = encryptWalletVaultBackup(pair.secret(), 'correct-horse');
        assert.equal(decryptWalletVaultBackup(vault, 'correct-horse'), pair.secret());
        assert.throws(() => decryptWalletVaultBackup(vault, 'wrong-password'));
    });
});

describe('registered in-WhatsApp flows', () => {
    it('greets with an interactive menu of in-chat actions', async () => {
        const { deps, sent } = createMockDeps();
        await say(deps, 'm1', 'hi');
        assert.equal(sent[0]?.kind, 'list');
        if (sent[0]?.kind === 'list') {
            assert.ok(sent[0].rows.some((r) => r.id === 'menu_send'));
            assert.ok(sent[0].rows.some((r) => r.id === 'menu_buy'));
            assert.ok(sent[0].rows.some((r) => r.id === 'menu_swap'));
        }
    });

    it('returns live balances', async () => {
        const { deps, sent } = createMockDeps();
        await say(deps, 'm2', 'balance');
        assert.match(bodies(sent), /25\.50/);
        assert.doesNotMatch(bodies(sent), /wallet_secret|S[A-Z2-7]{20,}/);
    });

    it('walks send → confirm summary → PIN → executes', async () => {
        const { deps, sent, actions } = createMockDeps();
        await say(deps, 's1', 'send 10 0970001112');
        assert.match(bodies(sent), /Confirm send/);
        assert.doesNotMatch(bodies(sent), /dashboard\/send/);
        await say(deps, 's2', '1234');
        assert.deepEqual(actions, ['send:10:0970001112']);
        assert.match(bodies(sent), /claim\/tok/);
        assert.doesNotMatch(bodies(sent), /1234/);
    });

    it('rejects a bad PIN and does not send', async () => {
        const { deps, sent, actions } = createMockDeps({ pinOk: false });
        await say(deps, 's3', 'send 10 0970001112');
        await say(deps, 's4', '9999');
        assert.equal(actions.length, 0);
        assert.match(bodies(sent), /Incorrect PIN/);
    });

    it('locks after the PIN checker reports lockout', async () => {
        const { deps, sent, actions } = createMockDeps({ pinLocked: true });
        await say(deps, 's5', 'send 10 0970001112');
        await say(deps, 's6', '1234');
        assert.equal(actions.length, 0);
        assert.match(bodies(sent), /Too many incorrect PINs/);
    });

    it('runs cash out after operator, phone, and PIN', async () => {
        const { deps, sent, actions } = createMockDeps();
        await say(deps, 'c1', 'cashout 20');
        await say(deps, 'c2', 'mtn');
        await say(deps, 'c3', 'me');
        assert.match(bodies(sent), /Confirm cash out/);
        await say(deps, 'c4', '1234');
        assert.deepEqual(actions, ['cashout:20:mtn']);
    });

    it('starts a mobile money buy without a PIN', async () => {
        const { deps, sent, actions } = createMockDeps();
        await say(deps, 'b1', 'buy 50');
        await say(deps, 'b2', 'airtel');
        await say(deps, 'b3', 'me');
        await handleWhatsAppInboundMessage(
            { id: 'b4', from: '260971234567', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'confirm_yes', title: 'Confirm' } } },
            deps
        );
        assert.deepEqual(actions, ['buy:50:airtel']);
        assert.match(bodies(sent), /REF-1/);
    });

    it('quotes and executes a swap after PIN', async () => {
        const { deps, sent, actions } = createMockDeps();
        await say(deps, 'w1', 'swap');
        await say(deps, 'w2', 'usdc');
        await say(deps, 'w3', '5');
        assert.match(bodies(sent), /Confirm swap/);
        await say(deps, 'w4', '1234');
        assert.deepEqual(actions, ['swap:5:usdc']);
    });

    it('creates a money request in chat', async () => {
        const { deps, sent } = createMockDeps();
        await say(deps, 'r1', 'request 10 0970001112 lunch');
        assert.match(bodies(sent), /pay\/request\/10/);
    });

    it('asks browser-only wallets to enable cloud backup', async () => {
        const { deps, sent } = createMockDeps({ user: registeredUser({ canSign: false, hasBackup: false }) });
        await say(deps, 'p1', 'send 10 0970001112');
        assert.match(bodies(sent), /cloud backup/);
    });

    it('cancels a flow back to the menu', async () => {
        const { deps, sent, sessions } = createMockDeps();
        await say(deps, 'x1', 'cashout');
        await say(deps, 'x2', 'cancel');
        assert.equal(sessions.get('260971234567')?.flow, 'idle');
        assert.equal(sent.at(-1)?.kind, 'list');
    });
});

describe('onboarding, claims, and idempotency', () => {
    it('lets an unregistered user sign up and claim in WhatsApp', async () => {
        const { deps, sent, actions } = createMockDeps({
            user: null,
            claims: [{ amount: 18, asset: 'usdc', claimToken: 'tok_claim_1', senderName: 'Chanda' }],
        });
        await say(deps, 'u1', 'hi', '260979998887');
        assert.match(bodies(sent), /18\.00 USDC/);
        await say(deps, 'u2', 'start', '260979998887');
        await say(deps, 'u3', 'Chanda Banda', '260979998887');
        await say(deps, 'u4', 'chanda@example.com', '260979998887');
        await say(deps, 'u5', '123456', '260979998887');
        await say(deps, 'u6', '1234', '260979998887');
        await say(deps, 'u7', '1234', '260979998887');
        assert.ok(actions.includes('otp'));
        assert.ok(actions.includes('signup:chanda@example.com'));
        assert.match(bodies(sent), /Claimed 1 pending transfer/);
        assert.doesNotMatch(bodies(sent), /1234/);
    });

    it('does not execute a confirmed PIN twice', async () => {
        const { deps, actions } = createMockDeps();
        await say(deps, 'replay-1', 'send 10 0970001112');
        await say(deps, 'replay-2', '1234');
        await say(deps, 'replay-3', '1234');
        assert.deepEqual(actions, ['send:10:0970001112']);
    });

    it('replies to unsupported media instead of ignoring it', async () => {
        const { deps, sent } = createMockDeps();
        const result = await handleWhatsAppInboundMessage(
            { id: 'img-1', from: '260971234567', type: 'image' },
            deps
        );
        assert.equal(result, 'handled');
        assert.match(bodies(sent), /only read text/);
    });

    it('rejects invalid send amounts before asking for a PIN', async () => {
        const { deps, sent, sessions } = createMockDeps();
        await say(deps, 'amt-1', 'send');
        await say(deps, 'amt-2', 'usdc');
        await say(deps, 'amt-3', '0970001112');
        await say(deps, 'amt-4', '0');
        assert.match(bodies(sent), /valid USDC amount/);
        assert.equal(sessions.get('260971234567')?.step, 'amount');
    });

    it('surfaces insufficient balance without executing twice', async () => {
        const { deps, sent, actions } = createMockDeps({ sendError: 'Insufficient USDC balance. You have 1.' });
        await say(deps, 'bal-1', 'send 10 0970001112');
        await say(deps, 'bal-2', '1234');
        assert.equal(actions.length, 0);
        assert.match(bodies(sent), /Insufficient USDC/);
    });

    it('recovers from a Horizon-style failure and clears the session', async () => {
        const { deps, sent, sessions } = createMockDeps({ sendError: 'Horizon timeout' });
        await say(deps, 'hz-1', 'send 10 0970001112');
        await say(deps, 'hz-2', '1234');
        assert.match(bodies(sent), /Stellar network is busy|Horizon timeout|try again/i);
        assert.equal(sessions.get('260971234567')?.flow, 'idle');
    });

    it('treats an expired session as idle', async () => {
        const { deps, sent, sessions } = createMockDeps();
        sessions.set('260971234567', {
            flow: 'send',
            step: 'pin',
            params: { amount: '10', phone: '0970001112', asset: 'usdc' },
            expiresAt: Date.now() - 1000,
        });
        await say(deps, 'exp-1', '1234');
        assert.doesNotMatch(bodies(sent), /Sent 10/);
    });

    it('does not reply twice for the same Meta message id', async () => {
        const { deps, sent } = createMockDeps();
        const msg = { id: 'dup-1', from: '260971234567', type: 'text' as const, text: { body: 'balance' } };
        assert.equal(await handleWhatsAppInboundMessage(msg, deps), 'handled');
        assert.equal(await handleWhatsAppInboundMessage(msg, deps), 'duplicate');
        assert.equal(sent.filter((s) => s.kind === 'text').length, 1);
    });

    it('processes a webhook payload and ignores status-only events', async () => {
        const { deps, sent } = createMockDeps();
        await processWhatsAppWebhookPayload(
            {
                entry: [
                    {
                        changes: [
                            {
                                value: {
                                    statuses: [{ id: 'wamid.status', status: 'delivered', recipient_id: '260971234567' }],
                                    messages: [{ id: 'wamid.pay', from: '260971234567', type: 'text', text: { body: 'rates' } }],
                                },
                            },
                        ],
                    },
                ],
            },
            deps
        );
        assert.match(bodies(sent), /USDC buy/);
    });
});
