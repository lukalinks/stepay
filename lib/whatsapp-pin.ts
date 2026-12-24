import bcrypt from 'bcrypt';
import { sql } from '@/lib/db';

export const WHATSAPP_PIN_MIN = 4;
export const WHATSAPP_PIN_MAX = 6;
export const WHATSAPP_PIN_MAX_FAILURES = 5;
export const WHATSAPP_PIN_LOCK_MS = 15 * 60 * 1000;

export function normalizeWhatsAppPin(raw: string): string | null {
    const digits = raw.replace(/\D/g, '');
    if (digits.length < WHATSAPP_PIN_MIN || digits.length > WHATSAPP_PIN_MAX) return null;
    if (digits !== raw.trim()) return null;
    return digits;
}

export function isWhatsAppPinShape(raw: string): boolean {
    return normalizeWhatsAppPin(raw) != null;
}

export async function hashWhatsAppPin(pin: string): Promise<string> {
    return bcrypt.hash(pin, 10);
}

export async function verifyWhatsAppPinHash(pin: string, hash: string): Promise<boolean> {
    try {
        return await bcrypt.compare(pin, hash);
    } catch {
        return false;
    }
}

export type PinCheckResult =
    | { ok: true }
    | { ok: false; reason: 'missing' | 'locked' | 'invalid'; retryAfterSec?: number; remaining?: number };

export async function loadWhatsAppPinState(userId: string): Promise<{
    hash: string | null;
    failed: number;
    lockedUntil: Date | null;
}> {
    const rows = await sql`
        SELECT whatsapp_pin_hash, whatsapp_pin_failed, whatsapp_pin_locked_until
        FROM users WHERE id = ${userId} LIMIT 1
    `;
    const row = rows[0] as
        | {
              whatsapp_pin_hash?: string | null;
              whatsapp_pin_failed?: number | null;
              whatsapp_pin_locked_until?: string | Date | null;
          }
        | undefined;
    return {
        hash: row?.whatsapp_pin_hash?.trim() || null,
        failed: Number(row?.whatsapp_pin_failed ?? 0),
        lockedUntil: row?.whatsapp_pin_locked_until ? new Date(row.whatsapp_pin_locked_until) : null,
    };
}

export async function setWhatsAppPin(userId: string, pin: string): Promise<void> {
    const hash = await hashWhatsAppPin(pin);
    await sql`
        UPDATE users
        SET whatsapp_pin_hash = ${hash},
            whatsapp_pin_failed = 0,
            whatsapp_pin_locked_until = NULL,
            updated_at = NOW()
        WHERE id = ${userId}
    `;
}

export async function verifyWhatsAppPin(userId: string, pin: string): Promise<PinCheckResult> {
    const state = await loadWhatsAppPinState(userId);
    if (!state.hash) return { ok: false, reason: 'missing' };

    if (state.lockedUntil && state.lockedUntil.getTime() > Date.now()) {
        return {
            ok: false,
            reason: 'locked',
            retryAfterSec: Math.max(1, Math.ceil((state.lockedUntil.getTime() - Date.now()) / 1000)),
        };
    }

    const match = await verifyWhatsAppPinHash(pin, state.hash);
    if (match) {
        if (state.failed > 0 || state.lockedUntil) {
            await sql`
                UPDATE users
                SET whatsapp_pin_failed = 0, whatsapp_pin_locked_until = NULL, updated_at = NOW()
                WHERE id = ${userId}
            `;
        }
        return { ok: true };
    }

    const lockedUntil = new Date(Date.now() + WHATSAPP_PIN_LOCK_MS).toISOString();
    const updated = await sql`
        UPDATE users
        SET whatsapp_pin_failed = whatsapp_pin_failed + 1,
            whatsapp_pin_locked_until = CASE
                WHEN whatsapp_pin_failed + 1 >= ${WHATSAPP_PIN_MAX_FAILURES} THEN ${lockedUntil}::timestamptz
                ELSE whatsapp_pin_locked_until
            END,
            updated_at = NOW()
        WHERE id = ${userId}
        RETURNING whatsapp_pin_failed, whatsapp_pin_locked_until
    `;
    const row = updated[0] as { whatsapp_pin_failed?: number; whatsapp_pin_locked_until?: string | Date | null } | undefined;
    const failed = Number(row?.whatsapp_pin_failed ?? state.failed + 1);
    if (failed >= WHATSAPP_PIN_MAX_FAILURES) {
        return { ok: false, reason: 'locked', retryAfterSec: Math.ceil(WHATSAPP_PIN_LOCK_MS / 1000) };
    }
    return { ok: false, reason: 'invalid', remaining: WHATSAPP_PIN_MAX_FAILURES - failed };
}
