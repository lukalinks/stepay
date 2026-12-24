import { isValidZambianPhone, normalizeZambianPhone } from '@/lib/phone';

const GRAPH_API = 'https://graph.facebook.com/v21.0';

export function isWhatsAppConfigured(): boolean {
    return Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

/**
 * Digits-only WhatsApp recipient. Zambian numbers keep the existing 260XXXXXXXXX
 * normalization; other international numbers are passed through as E.164 digits.
 */
export function toWhatsAppRecipient(phone: string): string {
    const digits = phone.replace(/\s+/g, '').replace(/^\+/, '').replace(/\D/g, '');
    if (!digits) return '';

    // Full Zambian MSISDN from Meta or stored phone_normalized.
    if (/^260[0-9]{9}$/.test(digits)) return digits;

    // Local Zambian input (097… / 97…) — keep existing helper behavior.
    if (/^0?9[0-9]{8}$/.test(digits)) {
        return normalizeZambianPhone(phone);
    }

    // Other international WhatsApp senders: keep country-code digits, do not prefix 260.
    if (/^[1-9][0-9]{7,14}$/.test(digits) && !digits.startsWith('260')) {
        return digits.slice(0, 15);
    }

    if (isValidZambianPhone(phone)) {
        return normalizeZambianPhone(phone);
    }

    return digits.slice(0, 15);
}

export function isWhatsAppRecipient(phone: string): boolean {
    const to = toWhatsAppRecipient(phone);
    if (/^260[0-9]{9}$/.test(to)) return true;
    return /^[1-9][0-9]{7,14}$/.test(to);
}

function defaultTemplateName(): string {
    return process.env.WHATSAPP_TEMPLATE_ALERT?.trim() || 'stepay_alert';
}

function graphCredentials(): { token: string; phoneNumberId: string } | null {
    const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
    if (!token || !phoneNumberId) return null;
    return { token, phoneNumberId };
}

export function clampWhatsAppText(value: string, max: number): string {
    return value.trim().slice(0, max);
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableGraphStatus(status: number): boolean {
    return status === 429 || status >= 500;
}

async function postWhatsAppMessage(payload: Record<string, unknown>): Promise<boolean> {
    const creds = graphCredentials();
    if (!creds) return false;

    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const res = await fetch(`${GRAPH_API}/${creds.phoneNumberId}/messages`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${creds.token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(payload),
            });

            if (res.ok) return true;
            const errBody = await res.text().catch(() => '');
            console.error('[whatsapp] send failed:', res.status, errBody.slice(0, 300));
            if (!isRetryableGraphStatus(res.status) || attempt === 2) return false;
        } catch (err) {
            console.error('[whatsapp] send error:', err instanceof Error ? err.message : 'unknown');
            if (attempt === 2) return false;
        }
        await sleep(300 * 2 ** attempt);
    }
    return false;
}

/**
 * Send an approved template message (required for proactive outbound notifications).
 * Create template in Meta Business Manager, e.g. body: "{{1}}" named `stepay_alert`.
 */
export async function sendWhatsAppTemplateMessage(opts: {
    to: string;
    bodyText: string;
    templateName?: string;
}): Promise<boolean> {
    const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
    if (!token || !phoneNumberId) return false;

    const to = normalizeZambianPhone(opts.to);
    if (!/^260[0-9]{9}$/.test(to)) {
        console.warn('[whatsapp] invalid recipient:', opts.to);
        return false;
    }

    const body = opts.bodyText.trim().slice(0, 1000);
    if (!body) return false;

    try {
        const res = await fetch(`${GRAPH_API}/${phoneNumberId}/messages`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                messaging_product: 'whatsapp',
                to,
                type: 'template',
                template: {
                    name: opts.templateName ?? defaultTemplateName(),
                    language: { code: process.env.WHATSAPP_TEMPLATE_LANG?.trim() || 'en' },
                    components: [
                        {
                            type: 'body',
                            parameters: [{ type: 'text', text: body }],
                        },
                    ],
                },
            }),
        });

        if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            console.error('[whatsapp] template send failed:', res.status, errBody.slice(0, 500));
            return false;
        }
        return true;
    } catch (err) {
        console.error('[whatsapp] template send error:', err);
        return false;
    }
}

/** Free-form text reply (24-hour customer service window). */
export async function sendWhatsAppTextMessage(opts: {
    to: string;
    body: string;
    previewUrl?: boolean;
}): Promise<boolean> {
    const to = toWhatsAppRecipient(opts.to);
    if (!isWhatsAppRecipient(to)) {
        console.warn('[whatsapp] invalid text recipient');
        return false;
    }
    const body = clampWhatsAppText(opts.body, 4096);
    if (!body) return false;

    return postWhatsAppMessage({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'text',
        text: { preview_url: Boolean(opts.previewUrl), body },
    });
}

export type WhatsAppReplyButton = { id: string; title: string };

/** Up to 3 quick-reply buttons. */
export async function sendWhatsAppInteractiveButtons(opts: {
    to: string;
    body: string;
    buttons: WhatsAppReplyButton[];
    footer?: string;
}): Promise<boolean> {
    const to = toWhatsAppRecipient(opts.to);
    if (!isWhatsAppRecipient(to)) return false;

    const buttons = opts.buttons
        .slice(0, 3)
        .map((b) => ({
            type: 'reply' as const,
            reply: { id: clampWhatsAppText(b.id, 256), title: clampWhatsAppText(b.title, 20) },
        }))
        .filter((b) => b.reply.id && b.reply.title);
    if (!buttons.length) return false;

    const body = clampWhatsAppText(opts.body, 1024);
    if (!body) return false;

    return postWhatsAppMessage({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'interactive',
        interactive: {
            type: 'button',
            body: { text: body },
            ...(opts.footer?.trim() ? { footer: { text: clampWhatsAppText(opts.footer, 60) } } : {}),
            action: { buttons },
        },
    });
}

export type WhatsAppListRow = { id: string; title: string; description?: string };

/** Interactive list menu (max 10 rows). */
export async function sendWhatsAppInteractiveList(opts: {
    to: string;
    body: string;
    button: string;
    rows: WhatsAppListRow[];
    sectionTitle?: string;
    footer?: string;
}): Promise<boolean> {
    const to = toWhatsAppRecipient(opts.to);
    if (!isWhatsAppRecipient(to)) return false;

    const rows = opts.rows
        .slice(0, 10)
        .map((row) => ({
            id: clampWhatsAppText(row.id, 200),
            title: clampWhatsAppText(row.title, 24),
            ...(row.description?.trim() ? { description: clampWhatsAppText(row.description, 72) } : {}),
        }))
        .filter((row) => row.id && row.title);
    if (!rows.length) return false;

    const body = clampWhatsAppText(opts.body, 1024);
    const button = clampWhatsAppText(opts.button, 20);
    if (!body || !button) return false;

    return postWhatsAppMessage({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'interactive',
        interactive: {
            type: 'list',
            body: { text: body },
            ...(opts.footer?.trim() ? { footer: { text: clampWhatsAppText(opts.footer, 60) } } : {}),
            action: {
                button,
                sections: [
                    {
                        title: clampWhatsAppText(opts.sectionTitle ?? 'Stepay', 24),
                        rows,
                    },
                ],
            },
        },
    });
}

/** Mark an inbound message as read. Failures are ignored by callers. */
export async function markWhatsAppMessageRead(messageId: string): Promise<boolean> {
    const id = messageId.trim();
    if (!id) return false;
    return postWhatsAppMessage({
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: id,
    });
}
