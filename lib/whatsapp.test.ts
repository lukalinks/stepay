import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { clampWhatsAppText, isWhatsAppRecipient, toWhatsAppRecipient } from './whatsapp';
import { parseStellarAmount, parseZmwAmount } from './whatsapp-amount';
import { parseSessionPayload } from './whatsapp-session';
import { friendlyWhatsAppError } from './whatsapp-errors';
import {
    extractWhatsAppMessages,
    inboundCommandText,
    parseWhatsAppWebhookPayload,
    verifyWhatsAppSignature,
} from './whatsapp-webhook';
import {
    cashoutDeepLink,
    formatHistoryLine,
    parseWhatsAppCommand,
    sendDeepLink,
} from './whatsapp-commands';

const ORIGINAL_SECRET = process.env.WHATSAPP_APP_SECRET;
const ORIGINAL_AUTH_URL = process.env.AUTH_URL;

afterEach(() => {
    if (ORIGINAL_SECRET === undefined) delete process.env.WHATSAPP_APP_SECRET;
    else process.env.WHATSAPP_APP_SECRET = ORIGINAL_SECRET;
    if (ORIGINAL_AUTH_URL === undefined) delete process.env.AUTH_URL;
    else process.env.AUTH_URL = ORIGINAL_AUTH_URL;
});

describe('WhatsApp recipient normalization', () => {
    it('keeps Zambian numbers on the existing 260XXXXXXXXX form', () => {
        assert.equal(toWhatsAppRecipient('0971234567'), '260971234567');
        assert.equal(toWhatsAppRecipient('971234567'), '260971234567');
        assert.equal(toWhatsAppRecipient('+260971234567'), '260971234567');
        assert.equal(toWhatsAppRecipient('260971234567'), '260971234567');
        assert.equal(toWhatsAppRecipient('097-123-4567'), '260971234567');
        assert.equal(toWhatsAppRecipient('+260 97 123 4567'), '260971234567');
        assert.equal(isWhatsAppRecipient('0971234567'), true);
    });

    it('accepts other international WhatsApp senders without forcing 260', () => {
        assert.equal(toWhatsAppRecipient('14155552671'), '14155552671');
        assert.equal(toWhatsAppRecipient('+27821234567'), '27821234567');
        assert.equal(isWhatsAppRecipient('14155552671'), true);
        assert.equal(isWhatsAppRecipient('123'), false);
    });
});

describe('webhook signature validation', () => {
    it('accepts a valid HMAC SHA-256 signature', () => {
        process.env.WHATSAPP_APP_SECRET = 'test-secret';
        const body = '{"ok":true}';
        const hex = createHmac('sha256', 'test-secret').update(body).digest('hex');
        assert.equal(verifyWhatsAppSignature(body, `sha256=${hex}`), true);
    });

    it('rejects a missing or invalid signature when the secret is set', () => {
        process.env.WHATSAPP_APP_SECRET = 'test-secret';
        const body = '{"ok":true}';
        assert.equal(verifyWhatsAppSignature(body, null), false);
        assert.equal(verifyWhatsAppSignature(body, 'sha256=deadbeef'), false);
        const hex = createHmac('sha256', 'other-secret').update(body).digest('hex');
        assert.equal(verifyWhatsAppSignature(body, `sha256=${hex}`), false);
    });

    it('skips verification when WHATSAPP_APP_SECRET is unset', () => {
        delete process.env.WHATSAPP_APP_SECRET;
        assert.equal(verifyWhatsAppSignature('{}', null), true);
    });
});

describe('amount, session, clamp, and error helpers', () => {
    it('rejects NaN, zero, negative, and over-precise Stellar amounts', () => {
        assert.equal(parseStellarAmount('10', 'usdc'), 10);
        assert.equal(parseStellarAmount('0', 'usdc'), null);
        assert.equal(parseStellarAmount('-5', 'usdc'), null);
        assert.equal(parseStellarAmount('1.12345678', 'usdc'), null);
        assert.equal(parseZmwAmount('50'), 50);
        assert.equal(parseZmwAmount('0'), null);
    });

    it('expires stale sessions', () => {
        const expired = parseSessionPayload(
            'send',
            JSON.stringify({ flow: 'send', step: 'pin', params: {}, expiresAt: Date.now() - 10 }),
            new Date(Date.now() - 9 * 60 * 1000)
        );
        assert.equal(expired.flow, 'idle');
    });

    it('clamps Meta field lengths', () => {
        assert.equal(clampWhatsAppText('abcdefghijklmnopqrstuvwxyz', 20).length, 20);
        assert.equal(clampWhatsAppText('x'.repeat(5000), 4096).length, 4096);
    });

    it('maps Horizon and trustline failures to friendly copy', () => {
        assert.match(friendlyWhatsAppError(new Error('Horizon timeout')), /Stellar network is busy/);
        assert.match(friendlyWhatsAppError(new Error('Enable USDC trustline')), /USDC is not enabled/);
        assert.doesNotMatch(friendlyWhatsAppError(new Error('wallet secret SABCDEF')), /SABCDEF/);
    });
});

describe('inbound payload parsing', () => {
    it('reads text and interactive replies', () => {
        const payload = parseWhatsAppWebhookPayload(
            JSON.stringify({
                entry: [
                    {
                        changes: [
                            {
                                value: {
                                    messages: [
                                        { id: 'wamid.1', from: '260971234567', type: 'text', text: { body: 'balance' } },
                                        {
                                            id: 'wamid.2',
                                            from: '260971234567',
                                            type: 'interactive',
                                            interactive: { type: 'list_reply', list_reply: { id: 'menu_history', title: 'Recent activity' } },
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            })
        );
        const messages = extractWhatsAppMessages(payload);
        assert.equal(messages.length, 2);
        assert.equal(inboundCommandText(messages[0]!), 'balance');
        assert.equal(inboundCommandText(messages[1]!), 'menu_history');
    });
});

describe('command parsing', () => {
    it('maps greetings and aliases', () => {
        assert.equal(parseWhatsAppCommand('Hi').name, 'menu');
        assert.equal(parseWhatsAppCommand('HELLO').name, 'menu');
        assert.equal(parseWhatsAppCommand('help').name, 'menu');
        assert.equal(parseWhatsAppCommand('bal').name, 'balance');
        assert.equal(parseWhatsAppCommand('activity').name, 'history');
        assert.equal(parseWhatsAppCommand('link').name, 'receive');
        assert.equal(parseWhatsAppCommand('rates').name, 'rates');
        assert.equal(parseWhatsAppCommand('buy').name, 'buy');
        assert.equal(parseWhatsAppCommand('swap').name, 'swap');
        assert.equal(parseWhatsAppCommand('claim').name, 'claim');
        assert.equal(parseWhatsAppCommand('pin').name, 'pin');
        assert.equal(parseWhatsAppCommand('start').name, 'start');
        assert.equal(parseWhatsAppCommand('cancel').name, 'cancel');
    });

    it('parses request, send, and cashout arguments', () => {
        const req = parseWhatsAppCommand('request 10 0971234567 lunch split');
        assert.equal(req.name, 'request');
        assert.equal(req.amount, 10);
        assert.equal(req.phone, '0971234567');
        assert.equal(req.note, 'lunch split');

        const send = parseWhatsAppCommand('send 5.5 usdc +260971234567');
        assert.equal(send.name, 'send');
        assert.equal(send.amount, 5.5);
        assert.equal(send.asset, 'usdc');
        assert.equal(send.phone, '+260971234567');

        const sendAddr = parseWhatsAppCommand('send 2 GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF');
        assert.equal(sendAddr.address, 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF');

        const cash = parseWhatsAppCommand('cashout 20 xlm');
        assert.equal(cash.name, 'cashout');
        assert.equal(cash.amount, 20);
        assert.equal(cash.asset, 'xlm');
    });

    it('maps interactive menu ids', () => {
        assert.equal(parseWhatsAppCommand('menu_balance').name, 'balance');
        assert.equal(parseWhatsAppCommand('menu_cashout').name, 'cashout');
    });

    it('uses session state for guided follow-ups', () => {
        const follow = parseWhatsAppCommand('12 0971234567 dinner', 'awaiting_request');
        assert.equal(follow.name, 'request');
        assert.equal(follow.amount, 12);
        assert.equal(follow.phone, '0971234567');
        assert.equal(follow.note, 'dinner');
    });

    it('builds signing deep links without secrets', () => {
        process.env.AUTH_URL = 'https://stepay.pro';
        const send = sendDeepLink({ amount: 10, phone: '0971234567', asset: 'usdc' });
        assert.match(send, /^https:\/\/stepay\.pro\/dashboard\/send\?/);
        assert.match(send, /amount=10/);
        assert.match(send, /phone=971234567/);
        assert.doesNotMatch(send, /S[A-Z0-9]{20,}/);

        const cash = cashoutDeepLink({ amount: 15, asset: 'usdc' });
        assert.match(cash, /\/dashboard\/sell\?/);
        assert.match(cash, /amount=15/);
    });

    it('formats history with direction, amount, status, and date', () => {
        const line = formatHistoryLine({
            type: 'RECEIVE',
            asset: 'usdc',
            amount: 12.5,
            status: 'COMPLETED',
            createdAt: '2026-12-24T10:00:00.000Z',
        });
        assert.match(line, /Receive/);
        assert.match(line, /12\.50 USDC/);
        assert.match(line, /Completed/);
        assert.match(line, /24 Dec/);
    });
});
