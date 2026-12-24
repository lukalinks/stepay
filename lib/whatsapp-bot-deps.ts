import { sql } from '@/lib/db';
import { createMoneyRequest } from '@/lib/money-requests';
import { getOrCreatePayLink } from '@/lib/pay-links';
import { isValidZambianPhone, normalizeZambianPhone } from '@/lib/phone';
import { checkRateLimit } from '@/lib/rate-limit';
import { cryptoToZmw, cryptoToZmwForBuy, getFees, getRates, swapQuote } from '@/lib/rates';
import { StellarService } from '@/lib/stellar';
import { executeSend } from '@/lib/operations/send';
import { executeSell } from '@/lib/operations/sell';
import { executeSwap } from '@/lib/operations/swap';
import { autoClaimPendingForUser } from '@/lib/phone-pay';
import { canSignupWithEmail } from '@/lib/access-control';
import { createSignupVerification } from '@/lib/signup-verify';
import { deliverConfirmCode } from '@/lib/confirm-delivery';
import { createWhatsAppBuy } from '@/lib/whatsapp-buy';
import { createWhatsAppUser, enableWhatsAppSigningWithPassword, userCanWhatsAppSign, userHasCloudBackup } from '@/lib/whatsapp-account';
import { setWhatsAppPin, verifyWhatsAppPin } from '@/lib/whatsapp-pin';
import { idleSession, parseSessionPayload, type WhatsAppSession } from '@/lib/whatsapp-session';
import { withWhatsAppPhoneLock } from '@/lib/whatsapp-lock';
import { friendlyWhatsAppError, logWhatsAppDiagnostic } from '@/lib/whatsapp-errors';
import { validateSend } from '@/lib/operations/send';
import { validateSell } from '@/lib/operations/sell';
import { validateSwap } from '@/lib/operations/swap';
import { hashConfirmCode } from '@/lib/wallet-crypto';
import type { BotUser, PendingClaim, WhatsAppBotDeps } from '@/lib/whatsapp-bot';
import {
    markWhatsAppMessageRead,
    sendWhatsAppInteractiveButtons,
    sendWhatsAppInteractiveList,
    sendWhatsAppTextMessage,
    toWhatsAppRecipient,
} from '@/lib/whatsapp';

function phoneLookupKeys(fromPhone: string): { digits: string; zambian: string | null; last9: string | null } {
    const digits = toWhatsAppRecipient(fromPhone) || fromPhone.replace(/\D/g, '');
    const zambian = isValidZambianPhone(fromPhone) || isValidZambianPhone(digits) ? normalizeZambianPhone(fromPhone) : null;
    const last9 = zambian ? zambian.slice(-9) : null;
    return { digits, zambian, last9 };
}

function waRequest(): Request {
    return new Request('https://stepay.pro/api/hooks/whatsapp');
}

async function findUserByPhone(fromPhone: string): Promise<BotUser | null> {
    const { digits, zambian, last9 } = phoneLookupKeys(fromPhone);
    if (!digits) return null;

    const rows = zambian && last9
        ? await sql`
            SELECT id, full_name, wallet_public, phone_number, country_code, suspended,
                   whatsapp_pin_hash, wallet_secret, wallet_secret_enc, wallet_backup_enc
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
            SELECT id, full_name, wallet_public, phone_number, country_code, suspended,
                   whatsapp_pin_hash, wallet_secret, wallet_secret_enc, wallet_backup_enc
            FROM users
            WHERE phone_normalized = ${digits}
               OR regexp_replace(coalesce(phone_number, ''), '\\D', '', 'g') = ${digits}
            LIMIT 1
        `;
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
        id: String(row.id),
        fullName: (row.full_name as string | null) ?? null,
        walletPublic: String(row.wallet_public || ''),
        phoneNumber: (row.phone_number as string | null) ?? null,
        countryCode: (row.country_code as string | null) ?? null,
        suspended: Boolean(row.suspended),
        hasPin: Boolean(String(row.whatsapp_pin_hash || '').trim()),
        canSign: Boolean(String(row.wallet_secret_enc || '').trim() || String(row.wallet_secret || '').trim()),
        hasBackup: Boolean(String(row.wallet_backup_enc || '').trim()),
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
        // Fail closed: never execute bot logic if we cannot prove this message id is new.
        return false;
    }
}

async function getSession(phone: string): Promise<WhatsAppSession> {
    try {
        const rows = await sql`
            SELECT state, payload_json, updated_at FROM whatsapp_bot_sessions WHERE phone = ${phone} LIMIT 1
        `;
        const row = rows[0] as { state?: string; payload_json?: string | null; updated_at?: string | Date } | undefined;
        if (!row) return idleSession();
        return parseSessionPayload(row.state, row.payload_json, row.updated_at);
    } catch {
        return idleSession();
    }
}

async function setSession(phone: string, session: WhatsAppSession): Promise<void> {
    try {
        if (session.flow === 'idle') {
            await sql`DELETE FROM whatsapp_bot_sessions WHERE phone = ${phone}`;
            return;
        }
        const payload = JSON.stringify(session);
        await sql`
            INSERT INTO whatsapp_bot_sessions (phone, state, payload_json, updated_at)
            VALUES (${phone}, ${session.flow}, ${payload}, NOW())
            ON CONFLICT (phone) DO UPDATE SET state = ${session.flow}, payload_json = ${payload}, updated_at = NOW()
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
            return (rows as unknown as Array<Record<string, unknown>>).map((tx) => ({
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
        async quoteSellZmw(amount, asset) {
            const [rates, fees] = await Promise.all([getRates(), getFees()]);
            return cryptoToZmw(amount, asset, rates, fees);
        },
        async quoteSwap(amount, from, to) {
            const [rates, fees] = await Promise.all([getRates(), getFees()]);
            return swapQuote(amount, from, to, rates, fees).toAmount;
        },
        async quoteBuyZmw(amountCrypto, asset) {
            const [rates, fees] = await Promise.all([getRates(), getFees()]);
            return cryptoToZmwForBuy(amountCrypto, asset, rates, fees);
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
                const result = await checkRateLimit(`whatsapp-bot:${phone}`, 30, 60_000);
                return result.ok;
            } catch {
                return true;
            }
        },
        setPin: (userId, pin) => setWhatsAppPin(userId, pin),
        verifyPin: (userId, pin) => verifyWhatsAppPin(userId, pin),
        enableSigningWithPassword: (userId, password) => enableWhatsAppSigningWithPassword(userId, password),
        async executeSend(opts) {
            const payload = opts.address
                ? { mode: 'address' as const, to: opts.address, amount: opts.amount, asset: opts.asset }
                : { mode: 'phone' as const, phone: opts.phone, amount: opts.amount, asset: opts.asset };
            try {
                await validateSend(opts.userId, payload);
                return await executeSend(opts.userId, payload, { intentId: `wa-${Date.now()}`, request: waRequest() });
            } catch (err) {
                logWhatsAppDiagnostic('send', err, { userId: opts.userId });
                throw new Error(friendlyWhatsAppError(err));
            }
        },
        async executeCashout(opts) {
            try {
                await validateSell(opts.userId, {
                    amount: opts.amount,
                    asset: opts.asset,
                    phone: opts.phone,
                    operator: opts.operator,
                });
                const result = await executeSell(
                    opts.userId,
                    { amount: opts.amount, asset: opts.asset, phone: opts.phone, operator: opts.operator },
                    { intentId: `wa-${Date.now()}`, request: waRequest() }
                );
                return { message: result.message, txHash: result.txHash };
            } catch (err) {
                logWhatsAppDiagnostic('cashout', err, { userId: opts.userId });
                throw new Error(friendlyWhatsAppError(err));
            }
        },
        async executeSwap(opts) {
            try {
                await validateSwap(opts.userId, { from: opts.from, to: opts.to, amount: opts.amount });
            } catch (err) {
                logWhatsAppDiagnostic('swap-validate', err, { userId: opts.userId });
                throw new Error(friendlyWhatsAppError(err));
            }
            const result = await executeSwap(
                opts.userId,
                { from: opts.from, to: opts.to, amount: opts.amount },
                { intentId: `wa-${Date.now()}`, request: waRequest() }
            ).catch((err) => {
                logWhatsAppDiagnostic('swap', err, { userId: opts.userId });
                throw new Error(friendlyWhatsAppError(err));
            });
            const message =
                result && typeof result === 'object' && 'message' in result
                    ? String((result as { message?: string }).message || 'Swap complete.')
                    : 'Swap complete.';
            const txHash =
                result && typeof result === 'object' && 'txHash' in result
                    ? String((result as { txHash?: string }).txHash || '')
                    : undefined;
            return { message, txHash };
        },
        async executeBuy(opts) {
            try {
                const result = await createWhatsAppBuy(opts);
                return { message: result.message, reference: result.reference };
            } catch (err) {
                logWhatsAppDiagnostic('buy', err, { userId: opts.userId });
                throw new Error(friendlyWhatsAppError(err));
            }
        },
        withPhoneLock: (phone, fn) => withWhatsAppPhoneLock(phone, fn),
        claimPending: (userId) => autoClaimPendingForUser(userId),
        async startSignupOtp(email) {
            const { signupId, confirmCode } = await createSignupVerification(email, `Wa${Date.now()}!pinxx`, 'ZM');
            await deliverConfirmCode(email, confirmCode, 'signup');
            return { signupId };
        },
        async verifySignupOtp(signupId, code) {
            const rows = await sql`SELECT confirm_code_hash, expires_at, attempts FROM signup_verifications WHERE id = ${signupId} LIMIT 1`;
            const row = rows[0] as { confirm_code_hash?: string; expires_at?: string; attempts?: number } | undefined;
            if (!row) throw new Error('Verification request not found. Start signup again.');
            if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
                await sql`DELETE FROM signup_verifications WHERE id = ${signupId}`;
                throw new Error('Verification code expired. Send *start* to try again.');
            }
            const [salt, expected] = String(row.confirm_code_hash || '').split('|');
            const normalized = code.replace(/\D/g, '');
            if (normalized.length !== 6 || !salt || !expected || hashConfirmCode(normalized, salt) !== expected) {
                const attempts = Number(row.attempts ?? 0) + 1;
                if (attempts >= 5) {
                    await sql`DELETE FROM signup_verifications WHERE id = ${signupId}`;
                    throw new Error('Too many incorrect codes. Send *start* to try again.');
                }
                await sql`UPDATE signup_verifications SET attempts = ${attempts} WHERE id = ${signupId}`;
                throw new Error('Incorrect verification code.');
            }
        },
        async createAccount(opts) {
            return createWhatsAppUser(opts);
        },
        async canSignupEmail(email) {
            const access = await canSignupWithEmail(email);
            return access.allowed;
        },
    };
}

export { userCanWhatsAppSign, userHasCloudBackup };
