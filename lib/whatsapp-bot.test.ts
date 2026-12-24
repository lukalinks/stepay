import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    handleWhatsAppInboundMessage,
    processWhatsAppWebhookPayload,
    type BotSessionState,
    type BotUser,
    type PendingClaim,
    type WhatsAppBotDeps,
} from './whatsapp-bot';

type Sent =
    | { kind: 'text'; to: string; body: string }
    | { kind: 'buttons'; to: string; body: string; buttons: { id: string; title: string }[] }
    | { kind: 'list'; to: string; body: string; rows: { id: string; title: string }[] };

function createMockDeps(opts?: {
    user?: BotUser | null;
    claims?: PendingClaim[];
    duplicateIds?: Set<string>;
}): { deps: WhatsAppBotDeps; sent: Sent[]; claimed: string[]; sessions: Map<string, BotSessionState> } {
    const sent: Sent[] = [];
    const claimed: string[] = [];
    const seen = opts?.duplicateIds ?? new Set<string>();
    const sessions = new Map<string, BotSessionState>();
    const user = opts?.user === undefined ? registeredUser() : opts.user;

    const deps: WhatsAppBotDeps = {
        async claimMessageId(messageId) {
            if (seen.has(messageId)) return false;
            seen.add(messageId);
            claimed.push(messageId);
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
            return [
                {
                    type: 'SEND',
                    asset: 'usdc',
                    amount: 4,
                    status: 'COMPLETED',
                    createdAt: '2026-12-23T08:00:00.000Z',
                },
            ];
        },
        async getPayLink() {
            return { payUrl: 'https://stepay.pro/pay/abc123', walletPublic: user?.walletPublic ?? null };
        },
        async getRates() {
            return { usdcBuy: 26.1, usdcSell: 25.4, xlmBuy: 3.6, xlmSell: 3.4 };
        },
        async createMoneyRequest(input) {
            return { payUrl: `https://stepay.pro/pay/request/${input.amount}` };
        },
        async getSession(phone) {
            return sessions.get(phone) ?? 'idle';
        },
        async setSession(phone, state) {
            sessions.set(phone, state);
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
    };

    return { deps, sent, claimed, sessions };
}

function registeredUser(): BotUser {
    return {
        id: 'user-1',
        fullName: 'Luka Yooma',
        walletPublic: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
        phoneNumber: '0971234567',
        countryCode: 'ZM',
        suspended: false,
    };
}

function textBodies(sent: Sent[]): string {
    return sent
        .map((s) => (s.kind === 'text' || s.kind === 'buttons' || s.kind === 'list' ? s.body : ''))
        .join('\n');
}

describe('registered user flows', () => {
    it('greets with an interactive menu', async () => {
        const { deps, sent } = createMockDeps();
        const result = await handleWhatsAppInboundMessage(
            { id: 'm1', from: '260971234567', type: 'text', text: { body: 'hi' } },
            deps
        );
        assert.equal(result, 'handled');
        assert.equal(sent[0]?.kind, 'list');
        if (sent[0]?.kind === 'list') {
            assert.ok(sent[0].rows.some((r) => r.id === 'menu_balance'));
            assert.ok(sent[0].rows.some((r) => r.id === 'menu_send'));
        }
        assert.match(textBodies(sent), /Luka/);
    });

    it('returns live balances for a registered user', async () => {
        const { deps, sent } = createMockDeps();
        await handleWhatsAppInboundMessage(
            { id: 'm2', from: '260971234567', type: 'text', text: { body: 'balance' } },
            deps
        );
        const body = textBodies(sent);
        assert.match(body, /25\.50/);
        assert.match(body, /USDC/);
        assert.match(body, /ZMW 672\.50/);
        assert.doesNotMatch(body, /wallet_secret|S[A-Z2-7]{20,}/);
    });

    it('handles interactive list replies', async () => {
        const { deps, sent } = createMockDeps();
        await handleWhatsAppInboundMessage(
            {
                id: 'm3',
                from: '260971234567',
                type: 'interactive',
                interactive: { type: 'list_reply', list_reply: { id: 'menu_history', title: 'Recent activity' } },
            },
            deps
        );
        assert.match(textBodies(sent), /Recent activity/);
        assert.match(textBodies(sent), /4\.00 USDC/);
    });

    it('returns the pay link and public key', async () => {
        const { deps, sent } = createMockDeps();
        await handleWhatsAppInboundMessage(
            { id: 'm4', from: '260971234567', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'menu_receive', title: 'Pay link' } } },
            deps
        );
        const body = textBodies(sent);
        assert.match(body, /https:\/\/stepay\.pro\/pay\/abc123/);
        assert.match(body, /GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF/);
    });

    it('creates a money request server-side', async () => {
        const { deps, sent } = createMockDeps();
        await handleWhatsAppInboundMessage(
            { id: 'm5', from: '260971234567', type: 'text', text: { body: 'request 10 0970001112 lunch' } },
            deps
        );
        assert.match(textBodies(sent), /pay\/request\/10/);
    });

    it('never signs sends and returns a dashboard deep link', async () => {
        process.env.AUTH_URL = 'https://stepay.pro';
        const { deps, sent } = createMockDeps();
        await handleWhatsAppInboundMessage(
            { id: 'm6', from: '260971234567', type: 'text', text: { body: 'send 10 0970001112' } },
            deps
        );
        const body = textBodies(sent);
        assert.match(body, /dashboard\/send/);
        assert.match(body, /amount=10/);
        assert.match(body, /sign/i);
        assert.doesNotMatch(body, /secret/i);
    });

    it('prompts when send arguments are missing', async () => {
        const { deps, sent, sessions } = createMockDeps();
        await handleWhatsAppInboundMessage(
            { id: 'm7', from: '260971234567', type: 'text', text: { body: 'send' } },
            deps
        );
        assert.equal(sessions.get('260971234567'), 'awaiting_send');
        assert.match(textBodies(sent), /never signs/i);
    });
});

describe('unregistered users and claims', () => {
    it('greets unknown numbers with a signup link', async () => {
        const { deps, sent } = createMockDeps({ user: null, claims: [] });
        await handleWhatsAppInboundMessage(
            { id: 'u1', from: '14155552671', type: 'text', text: { body: 'hello' } },
            deps
        );
        const body = textBodies(sent);
        assert.match(body, /https:\/\/stepay\.pro/);
        assert.match(body, /stablecoin wallet/i);
    });

    it('tells unregistered users about pending claimable transfers', async () => {
        const { deps, sent } = createMockDeps({
            user: null,
            claims: [{ amount: 18, asset: 'usdc', claimToken: 'tok_claim_1', senderName: 'Chanda' }],
        });
        await handleWhatsAppInboundMessage(
            { id: 'u2', from: '260979998887', type: 'text', text: { body: 'hi' } },
            deps
        );
        const body = textBodies(sent);
        assert.match(body, /18\.00 USDC/);
        assert.match(body, /claim\/tok_claim_1/);
        assert.match(body, /Chanda/);
    });
});

describe('deduplication and webhook processing', () => {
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
        assert.match(textBodies(sent), /USDC buy/);
    });
});
