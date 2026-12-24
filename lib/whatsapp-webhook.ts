import { createHmac, timingSafeEqual } from 'crypto';

export type WhatsAppInboundMessage = {
    id?: string;
    from?: string;
    type?: string;
    timestamp?: string;
    text?: { body?: string };
    interactive?: {
        type?: string;
        button_reply?: { id?: string; title?: string };
        list_reply?: { id?: string; title?: string; description?: string };
    };
};

export type WhatsAppStatusEvent = {
    id?: string;
    status?: string;
    recipient_id?: string;
};

export type WhatsAppWebhookPayload = {
    entry?: Array<{
        changes?: Array<{
            value?: {
                messages?: WhatsAppInboundMessage[];
                statuses?: WhatsAppStatusEvent[];
            };
        }>;
    }>;
};

function signaturesMatch(expectedHex: string, receivedHex: string): boolean {
    try {
        const expected = Buffer.from(expectedHex, 'hex');
        const received = Buffer.from(receivedHex, 'hex');
        if (expected.length === 0 || expected.length !== received.length) return false;
        return timingSafeEqual(expected, received);
    } catch {
        return false;
    }
}

/**
 * Verify Meta `X-Hub-Signature-256`.
 * When `WHATSAPP_APP_SECRET` is set, a valid signature is required.
 * When it is unset, verification is skipped (local/dev); production should always set it.
 */
export function verifyWhatsAppSignature(rawBody: string, signatureHeader: string | null): boolean {
    const secret = process.env.WHATSAPP_APP_SECRET?.trim();
    if (!secret) return true;
    if (!signatureHeader?.startsWith('sha256=')) return false;
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    const received = signatureHeader.slice('sha256='.length).trim();
    return signaturesMatch(expected, received);
}

export function whatsAppSignatureRequired(): boolean {
    return Boolean(process.env.WHATSAPP_APP_SECRET?.trim());
}

export function parseWhatsAppWebhookPayload(rawBody: string): WhatsAppWebhookPayload {
    const parsed = JSON.parse(rawBody) as unknown;
    if (!parsed || typeof parsed !== 'object') {
        throw new Error('Invalid webhook payload');
    }
    return parsed as WhatsAppWebhookPayload;
}

export function extractWhatsAppMessages(payload: WhatsAppWebhookPayload): WhatsAppInboundMessage[] {
    const messages: WhatsAppInboundMessage[] = [];
    for (const entry of payload.entry ?? []) {
        for (const change of entry.changes ?? []) {
            for (const msg of change.value?.messages ?? []) {
                messages.push(msg);
            }
        }
    }
    return messages;
}

export function extractWhatsAppStatuses(payload: WhatsAppWebhookPayload): WhatsAppStatusEvent[] {
    const statuses: WhatsAppStatusEvent[] = [];
    for (const entry of payload.entry ?? []) {
        for (const change of entry.changes ?? []) {
            for (const status of change.value?.statuses ?? []) {
                statuses.push(status);
            }
        }
    }
    return statuses;
}

/** Text body or interactive reply id/title used as the bot command source. */
export function inboundCommandText(msg: WhatsAppInboundMessage): string {
    if (msg.type === 'interactive') {
        const reply = msg.interactive?.button_reply ?? msg.interactive?.list_reply;
        return (reply?.id || reply?.title || '').trim();
    }
    if (msg.type === 'text') {
        return (msg.text?.body || '').trim();
    }
    return '';
}
