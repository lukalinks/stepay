import { NextResponse } from 'next/server';
import { getUserIdFromRequest } from '@/lib/auth';
import { stocksEnabled } from '@/lib/stocks/config';
import { listOrders, tradeErrorStatus, type Product } from '@/lib/stocks/trade';

export async function GET(request: Request) {
    const userId = await getUserIdFromRequest(request);
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!stocksEnabled()) return NextResponse.json({ error: 'Stocks are not enabled.' }, { status: 404 });
    const product = new URL(request.url).searchParams.get('product');
    try {
        const orders = await listOrders(userId, product === 'savings' || product === 'stock' ? (product as Product) : undefined);
        return NextResponse.json({ orders });
    } catch (err) {
        const mapped = tradeErrorStatus(err);
        return NextResponse.json({ error: mapped.message }, { status: mapped.status });
    }
}
