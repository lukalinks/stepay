import { sql } from '@/lib/db';
import { createMoneyRequest } from '@/lib/money-requests';
import { getOrCreatePayLink } from '@/lib/pay-links';
import { isValidZambianPhone, normalizeZambianPhone } from '@/lib/phone';
import { checkRateLimit } from '@/lib/rate-limit';
import { getRates } from '@/lib/rates';
import { StellarService } from '@/lib/stellar';
import type { BotSessionState, BotUser, PendingClaim, WhatsAppBotDeps } from '@/lib/whatsapp-bot';
import {
    markWhatsAppMessageRead,
    sendWhatsAppInteractiveButtons,
    sendWhatsAppInteractiveList,
    sendWhatsAppTextMessage,
    toWhatsAppRecipient,
} from '@/lib/whatsapp';

const SESSION_TTL_MS = 15 * 60 * 1000;

function phoneLookupKeys(fromPhone: string): { digits: string; zambian: string | null; last9: string | null } {
    const digits = toWhatsAppRecipient(fromPhone) || fromPhone.replace(/\D/g, '');
    const zambian = isValidZambianPhone(fromPhone) || isValidZambianPhone(digits) ? normalizeZambianPhone(fromPhone) : null;
    const last9 = zambian ? zambian.slice(-9) : null;
    return { digits, zambian, last9 };
}

async function findUserByPhone(fromPhone: string): Promise<BotUser | null> {
    const { digits, zambian, last9 } = phoneLookupKeys(fromPhone);
    if (!digits) return null;

    const rows = zambian && last9
        ? await sql`
            SELECT id, full_name, wallet_public, phone_number, country_code, suspended
            FROM users
            WHERE phone_normalized = ${digits}
               OR phone_normalized = ${zambian}
               OR regexp_replace(coalesce(phone_number, ''), '\\D', '', 'g') = ${digits}
               OR (
                 phone_normalized IS NULL
                 AND phone_number IS NOT NULL
                 AND regexp_replace(phone_number, '\\D', '', 'g') LIKE ${'%' + last9}
               )
            LIMIT 1
        `
        : await sql`
            SELECT id, full_name, wallet_public, phone_number, country_code, suspended
            FROM users
            WHERE phone_normalized = ${digits}
               OR regexp_replace(coalesce(phone_number, ''), '\\D', '', 'g') = ${digits}
            LIMIT 1
        `;
    const row = rows[0] as
        | {
              id: string;
              full_name?: string | null;
              wallet_public: string;
              phone_number?: string | null;
              country_code?: string | null;
              suspended?: boolean | null;
          }
        | undefined;
    if (!row) return null;
    return {
        id: String(row.id),
        fullName: row.full_name ?? null,
        walletPublic: String(row.wallet_public || ''),
        phoneNumber: row.phone_number ?? null,
        countryCode: row.country_code ?? null,
        suspended: Boolean(row.suspended),
    };
}

async function findPendingClaims(fromPhone: string): Promise<PendingClaim[]> {
    const { digits, zambian } = phoneLookupKeys(fromPhone);
    if (!digits) return [];

    const rows = await sql`
        SELECT p.amount, p.asset, p.claim_token, u.full_name AS sender_name
        FROM pending_phone_transfers p
        JOIN users u ON u.id = p.sender_id
        WHERE p.status = 'pending'
          AND p.expires_at > NOW()
          AND (
            p.recipient_phone_normalized = ${digits}
            OR p.recipient_phone_normalized = ${zambian ?? digits}
          )
        ORDER BY p.created_at DESC
        LIMIT 5
    `;

    return (rows as unknown as Array<{ amount: number; asset: string; claim_token: string; sender_name?: string | null }>).map(
        (row) => ({
            amount: Number(row.amount),
            asset: String(row.asset || 'usdc'),
            claimToken: String(row.claim_token),
            senderName: row.sender_name ?? null,
        })
    );
}

async function claimMessageId(messageId: string, fromPhone: string): Promise<boolean> {
    try {
        const inserted = await sql`
            INSERT INTO whatsapp_inbound_messages (message_id, from_phone)
            VALUES (${messageId}, ${fromPhone})
            ON CONFLICT (message_id) DO NOTHING
            RETURNING message_id
        `;
        return inserted.length > 0;
    } catch (err) {
        console.error('[whatsapp-bot] dedupe insert failed:', err instanceof Error ? err.message : 'unknown');
        // Webhook always ACKs 200, so fail open: a DB blip must not swallow the user's message.
        return true;
    }
}

async function getSession(phone: string): Promise<BotSessionState> {
    try {
        const rows = await sql`
            SELECT state, updated_at FROM whatsapp_bot_sessions WHERE phone = ${phone} LIMIT 1
        `;
        const row = rows[0] as { state?: string; updated_at?: string | Date } | undefined;
        if (!row?.state) return 'idle';
        const updated = row.updated_at ? new Date(row.updated_at).getTime() : 0;
        if (!updated || Date.now() - updated > SESSION_TTL_MS) return 'idle';
        if (row.state === 'awaiting_request' || row.state === 'awaiting_send' || row.state === 'awaiting_cashout') {
            return row.state;
        }
        return 'idle';
    } catch {
        return 'idle';
    }
}

async function setSession(phone: string, state: BotSessionState): Promise<void> {
    try {
        if (state === 'idle') {
            await sql`DELETE FROM whatsapp_bot_sessions WHERE phone = ${phone}`;
            return;
        }
        await sql`
            INSERT INTO whatsapp_bot_sessions (phone, state, updated_at)
            VALUES (${phone}, ${state}, NOW())
            ON CONFLICT (phone) DO UPDATE SET state = ${state}, updated_at = NOW()
        `;
    } catch (err) {
        console.error('[whatsapp-bot] session write failed:', err instanceof Error ? err.message : 'unknown');
    }
}

export function createProductionWhatsAppBotDeps(): WhatsAppBotDeps {
    return {
        claimMessageId,
        findUserByPhone,
        findPendingClaims,
        async getBalances(walletPublic: string) {
            const [xlm, usdc, rates] = await Promise.all([
                StellarService.getBalance(walletPublic),
                StellarService.getUSDCBalance(walletPublic),
                getRates(),
            ]);
            const xlmNum = Number(xlm) || 0;
            const usdcNum = Number(usdc) || 0;
            return {
                usdc,
                xlm,
                usdcZmw: (usdcNum * rates.usdc_sell).toFixed(2),
                xlmZmw: (xlmNum * rates.xlm_sell).toFixed(2),
                zmwTotal: (xlmNum * rates.xlm_sell + usdcNum * rates.usdc_sell).toFixed(2),
            };
        },
        async getRecentTransactions(userId: string, limit: number) {
            const rows = await sql`
                SELECT type, asset, amount_xlm, status, created_at
                FROM transactions
                WHERE user_id = ${userId}
                ORDER BY created_at DESC
                LIMIT ${limit}
            `;
            return (rows as Array<Record<string, unknown>>).map((tx) => ({
                type: String(tx.type || ''),
                asset: tx.asset ? String(tx.asset) : 'xlm',
                amount: Number(tx.amount_xlm) || 0,
                status: String(tx.status || ''),
                createdAt: String(tx.created_at || ''),
            }));
        },
        async getPayLink(userId: string) {
            const link = await getOrCreatePayLink(userId);
            return { payUrl: link.payUrl, walletPublic: link.walletPublic };
        },
        async getRates() {
            const rates = await getRates();
            return {
                usdcBuy: rates.usdc_buy,
                usdcSell: rates.usdc_sell,
                xlmBuy: rates.xlm_buy,
                xlmSell: rates.xlm_sell,
            };
        },
        async createMoneyRequest(opts) {
            const result = await createMoneyRequest(opts);
            return { payUrl: result.payUrl };
        },
        getSession,
        setSession,
        sendText: (to, body) => sendWhatsAppTextMessage({ to, body, previewUrl: true }),
        sendButtons: (to, body, buttons) => sendWhatsAppInteractiveButtons({ to, body, buttons }),
        sendList: (to, body, button, rows) => sendWhatsAppInteractiveList({ to, body, button, rows }),
        markRead: (messageId) => markWhatsAppMessageRead(messageId),
        async checkRateLimit(phone: string) {
            try {
                const result = await checkRateLimit(`whatsapp-bot:${phone}`, 20, 60_000);
                return result.ok;
            } catch {
                return true;
            }
        },
    };
}
