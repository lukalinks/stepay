import { NextResponse } from 'next/server';
import { getUserIdFromRequest } from '@/lib/auth';
import { stocksEnabled } from '@/lib/stocks/config';
import { confirmOrder, tradeErrorStatus } from '@/lib/stocks/trade';

export async function POST(request: Request) {
    const userId = await getUserIdFromRequest(request);
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!stocksEnabled()) return NextResponse.json({ error: 'Stocks are not enabled.' }, { status: 404 });
    const body = (await request.json().catch(() => ({}))) as { intentId?: string; confirmCode?: string };
    try {
        const result = await confirmOrder(userId, body.intentId ?? '', body.confirmCode ?? '');
        return NextResponse.json(result);
    } catch (err) {
        console.error('[stocks] confirm', err);
        const mapped = tradeErrorStatus(err);
        return NextResponse.json({ error: mapped.message }, { status: mapped.status });
    }
}
