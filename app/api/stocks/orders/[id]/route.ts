import { NextResponse } from 'next/server';
import { getUserIdFromRequest } from '@/lib/auth';
import { stocksEnabled } from '@/lib/stocks/config';
import { refreshOrder, tradeErrorStatus } from '@/lib/stocks/trade';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
    const userId = await getUserIdFromRequest(request);
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!stocksEnabled()) return NextResponse.json({ error: 'Stocks are not enabled.' }, { status: 404 });
    const { id } = await params;
    try {
        return NextResponse.json({ order: await refreshOrder(userId, id) });
    } catch (err) {
        const mapped = tradeErrorStatus(err);
        return NextResponse.json({ error: mapped.message }, { status: mapped.status });
    }
}
