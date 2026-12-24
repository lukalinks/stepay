const SECRETISH = /(S[A-Z2-7]{20,}|pin|password|secret|token|bearer)/i;

export function safeErrorMessage(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err ?? '');
    if (!raw || SECRETISH.test(raw)) {
        return 'Could not complete that request. Please try again or send *menu*.';
    }
    return raw.slice(0, 300);
}

export function friendlyWhatsAppError(err: unknown): string {
    const msg = safeErrorMessage(err);
    const m = msg.toLowerCase();
    if (m.includes('insufficient') || m.includes('balance')) return msg;
    if (m.includes('trustline') || m.includes('usdc on your wallet')) {
        return 'USDC is not enabled on this wallet yet. Buy USDC once, or open https://stepay.pro to finish wallet setup.';
    }
    if (m.includes('reserve') || (m.includes('keep') && m.includes('xlm'))) return msg;
    if (m.includes('timeout') || m.includes('horizon') || m.includes('network') || m.includes('503') || m.includes('502')) {
        return 'The Stellar network is busy. Please wait a moment and try again.';
    }
    if (m.includes('lenco') || m.includes('mobile money') || m.includes('collection') || m.includes('payout')) {
        return 'Mobile money is unavailable right now. Please try again shortly.';
    }
    if (m.includes('locked') || m.includes('pin')) return msg;
    return msg;
}

export function logWhatsAppDiagnostic(scope: string, err: unknown, extra?: Record<string, string | number | boolean | null>): void {
    const message = err instanceof Error ? err.message : 'unknown';
    const safe = SECRETISH.test(message) ? 'redacted' : message.slice(0, 200);
    console.error(`[whatsapp-bot] ${scope}`, { error: safe, ...extra });
}
