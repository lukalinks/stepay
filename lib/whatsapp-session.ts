export const WHATSAPP_SESSION_TTL_MS = 8 * 60 * 1000;

export type WhatsAppFlow =
    | 'idle'
    | 'onboard'
    | 'send'
    | 'buy'
    | 'cashout'
    | 'swap'
    | 'request'
    | 'pin'
    | 'enable_sign'
    | 'claim';

export type WhatsAppSession = {
    flow: WhatsAppFlow;
    step: string;
    params: Record<string, string>;
    expiresAt: number;
};

export function idleSession(): WhatsAppSession {
    return { flow: 'idle', step: '', params: {}, expiresAt: Date.now() + WHATSAPP_SESSION_TTL_MS };
}

export function freshSession(flow: WhatsAppFlow, step: string, params: Record<string, string> = {}): WhatsAppSession {
    return {
        flow,
        step,
        params,
        expiresAt: Date.now() + WHATSAPP_SESSION_TTL_MS,
    };
}

export function parseSessionPayload(state: string | null | undefined, payloadJson: string | null | undefined, updatedAt?: string | Date | null): WhatsAppSession {
    const updated = updatedAt ? new Date(updatedAt).getTime() : 0;
    if (!updated || Date.now() - updated > WHATSAPP_SESSION_TTL_MS) {
        return idleSession();
    }

    if (payloadJson?.trim()) {
        try {
            const parsed = JSON.parse(payloadJson) as Partial<WhatsAppSession>;
            if (parsed.expiresAt && parsed.expiresAt < Date.now()) return idleSession();
            if (parsed.flow && parsed.flow !== 'idle') {
                return {
                    flow: parsed.flow,
                    step: parsed.step || '',
                    params: parsed.params && typeof parsed.params === 'object' ? parsed.params : {},
                    expiresAt: parsed.expiresAt || Date.now() + WHATSAPP_SESSION_TTL_MS,
                };
            }
        } catch {
            // fall through
        }
    }

    // Legacy one-word states from the first bot version.
    if (state === 'awaiting_request') return freshSession('request', 'details');
    if (state === 'awaiting_send') return freshSession('send', 'details');
    if (state === 'awaiting_cashout') return freshSession('cashout', 'amount');
    return idleSession();
}

export function isCancelText(raw: string): boolean {
    const t = raw.trim().toLowerCase();
    return t === 'cancel' || t === 'menu' || t === 'stop' || t === 'exit';
}
