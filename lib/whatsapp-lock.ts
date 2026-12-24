import { sql } from '@/lib/db';

const LOCK_MS = 25_000;

export async function acquireWhatsAppPhoneLock(phone: string): Promise<string | null> {
    const token = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const until = new Date(Date.now() + LOCK_MS).toISOString();
    try {
        const rows = await sql`
            INSERT INTO whatsapp_bot_locks (phone, lock_token, locked_until)
            VALUES (${phone}, ${token}, ${until})
            ON CONFLICT (phone) DO UPDATE
            SET lock_token = ${token}, locked_until = ${until}
            WHERE whatsapp_bot_locks.locked_until < NOW()
            RETURNING lock_token
        `;
        return rows.length ? token : null;
    } catch (err) {
        console.error('[whatsapp-bot] lock acquire failed:', err instanceof Error ? err.message : 'unknown');
        return null;
    }
}

export async function releaseWhatsAppPhoneLock(phone: string, token: string): Promise<void> {
    try {
        await sql`
            DELETE FROM whatsapp_bot_locks
            WHERE phone = ${phone} AND lock_token = ${token}
        `;
    } catch {
        // lock expires on its own
    }
}

export async function withWhatsAppPhoneLock<T>(phone: string, fn: () => Promise<T>): Promise<T | 'busy'> {
    const token = await acquireWhatsAppPhoneLock(phone);
    if (!token) return 'busy';
    try {
        return await fn();
    } finally {
        await releaseWhatsAppPhoneLock(phone, token);
    }
}
