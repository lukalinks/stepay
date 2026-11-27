import { NextResponse } from 'next/server';
import { getUserIdFromRequest } from '@/lib/auth';
import { stocksEnabled } from '@/lib/stocks/config';
import { marketDetail, tradeErrorStatus } from '@/lib/stocks/trade';

export async function GET(request: Request, { params }: { params: Promise<{ symbol: string }> }) {
    const userId = await getUserIdFromRequest(request);
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!stocksEnabled()) return NextResponse.json({ error: 'Stocks are not enabled.' }, { status: 404 });
    const { symbol } = await params;
    const range = new URL(request.url).searchParams.get('range') || '1D';
    try {
        return NextResponse.json(await marketDetail(symbol, range));
    } catch (err) {
        console.error('[stocks] detail', err);
        const mapped = tradeErrorStatus(err);
        return NextResponse.json({ error: mapped.message }, { status: mapped.status });
    }
}
