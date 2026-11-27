import { NextResponse } from 'next/server';
import { getUserIdFromRequest } from '@/lib/auth';
import { stocksEnabled } from '@/lib/stocks/config';
import { finalizeOrder, tradeErrorStatus } from '@/lib/stocks/trade';

export async function POST(request: Request) {
    const userId = await getUserIdFromRequest(request);
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!stocksEnabled()) return NextResponse.json({ error: 'Stocks are not enabled.' }, { status: 404 });
    const body = (await request.json().catch(() => ({}))) as { intentId?: string; txHash?: string };
    try {
        const result = await finalizeOrder(userId, body.intentId ?? '', body.txHash ?? '');
        return NextResponse.json(result);
    } catch (err) {
        console.error('[stocks] finalize', err);
        const mapped = tradeErrorStatus(err);
        return NextResponse.json({ error: mapped.message }, { status: mapped.status });
    }
}
