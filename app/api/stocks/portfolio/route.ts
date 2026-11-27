import { NextResponse } from 'next/server';
import { getUserIdFromRequest } from '@/lib/auth';
import { stocksEnabled } from '@/lib/stocks/config';
import { portfolio, tradeErrorStatus } from '@/lib/stocks/trade';

export async function GET(request: Request) {
    const userId = await getUserIdFromRequest(request);
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!stocksEnabled()) return NextResponse.json({ error: 'Stocks are not enabled.' }, { status: 404 });
    try {
        return NextResponse.json(await portfolio(userId));
    } catch (err) {
        console.error('[stocks] portfolio', err);
        const mapped = tradeErrorStatus(err);
        return NextResponse.json({ error: mapped.message }, { status: mapped.status });
    }
}
