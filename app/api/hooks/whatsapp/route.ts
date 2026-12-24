import { NextResponse } from 'next/server';
import { createProductionWhatsAppBotDeps } from '@/lib/whatsapp-bot-deps';
import { processWhatsAppWebhookPayload } from '@/lib/whatsapp-bot';
import {
    parseWhatsAppWebhookPayload,
    verifyWhatsAppSignature,
    whatsAppSignatureRequired,
} from '@/lib/whatsapp-webhook';

export const dynamic = 'force-dynamic';

function verifyToken(): string {
    return process.env.WHATSAPP_VERIFY_TOKEN?.trim() || '';
}

/** GET — Meta webhook verification */
export async function GET(req: Request) {
    const url = new URL(req.url);
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');
    const expected = verifyToken();

    if (mode === 'subscribe' && token && expected && token === expected && challenge) {
        return new NextResponse(challenge, { status: 200 });
    }

    return NextResponse.json({
        ok: true,
        webhook: 'whatsapp',
        message: 'Stepay WhatsApp webhook. Configure GET verify + POST events in Meta.',
    });
}

/** POST — inbound messages. Always ACK 200 after a valid signature so Meta does not retry-storm. */
export async function POST(req: Request) {
    const rawBody = await req.text();
    const signature = req.headers.get('x-hub-signature-256');

    if (process.env.NODE_ENV === 'production' && !whatsAppSignatureRequired()) {
        console.error('[whatsapp] WHATSAPP_APP_SECRET is required in production');
        return NextResponse.json({ error: 'Webhook not configured' }, { status: 401 });
    }

    if (whatsAppSignatureRequired() && !verifyWhatsAppSignature(rawBody, signature)) {
        return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
    }

    if (!whatsAppSignatureRequired()) {
        console.warn('[whatsapp] WHATSAPP_APP_SECRET is not set; webhook signatures are not verified');
    }

    try {
        const payload = parseWhatsAppWebhookPayload(rawBody);
        if (!payload || typeof payload !== 'object') {
            return NextResponse.json({ ok: true });
        }
        await processWhatsAppWebhookPayload(payload, createProductionWhatsAppBotDeps());
    } catch (err) {
        console.error('[whatsapp] webhook handler error:', err instanceof Error ? err.message : 'unknown');
    }

    return NextResponse.json({ ok: true });
}

export async function OPTIONS() {
    return new NextResponse(null, { status: 204 });
}
