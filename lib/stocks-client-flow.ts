'use client';

import { getUnlockedSecret, isWalletUnlocked } from '@/lib/client-wallet';
import { clientExecutePlan, type ClientTxPlan } from '@/lib/client-stellar';

type SignResponse = {
    success?: boolean;
    requiresClientSign?: boolean;
    plan?: ClientTxPlan;
    error?: string;
    order?: Record<string, unknown>;
};

/** Confirm with the email code, then sign every transaction the server hands back. */
export async function runStockSignLoop(opts: {
    confirmUrl: string;
    finalizeUrl: string;
    intentId: string;
    confirmCode: string;
    onSigning?: () => void;
}): Promise<{ ok: true; data: SignResponse } | { ok: false; error: string }> {
    const confirm = await fetch(opts.confirmUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intentId: opts.intentId, confirmCode: opts.confirmCode }),
    });
    let data = (await confirm.json().catch(() => ({}))) as SignResponse;
    if (!confirm.ok) return { ok: false, error: data.error || 'Confirmation failed.' };

    let guard = 0;
    while (data.requiresClientSign && data.plan) {
        if (guard++ > 3) return { ok: false, error: 'This trade asked for too many signatures.' };
        if (!isWalletUnlocked()) return { ok: false, error: 'Unlock your wallet to sign this transaction.' };
        opts.onSigning?.();
        let txHash = '';
        try {
            txHash = await clientExecutePlan(data.plan, getUnlockedSecret());
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : 'Could not sign.' };
        }
        const fin = await fetch(opts.finalizeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ intentId: opts.intentId, txHash }),
        });
        data = (await fin.json().catch(() => ({}))) as SignResponse;
        if (!fin.ok) return { ok: false, error: data.error || 'Could not finish the trade.' };
    }
    return { ok: true, data };
}
