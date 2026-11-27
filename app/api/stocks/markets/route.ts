import { NextResponse } from 'next/server';
import { getUserIdFromRequest } from '@/lib/auth';
import { stocksEnabled } from '@/lib/stocks/config';
import { listMarkets, tradeErrorStatus } from '@/lib/stocks/trade';

export async function GET(request: Request) {
    const userId = await getUserIdFromRequest(request);
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!stocksEnabled()) return NextResponse.json({ error: 'Stocks are not enabled.' }, { status: 404 });
    try {
        const markets = await listMarkets();
        return NextResponse.json({ markets });
    } catch (err) {
        console.error('[stocks] markets', err);
        const mapped = tradeErrorStatus(err);
        return NextResponse.json({ error: mapped.message }, { status: mapped.status });
    }
}
