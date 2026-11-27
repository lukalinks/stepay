import { NextResponse } from 'next/server';
import { getUserIdFromRequest } from '@/lib/auth';
import { stocksEnabled } from '@/lib/stocks/config';
import { createIntent, tradeErrorStatus, type AmountCurrency, type Product, type Side } from '@/lib/stocks/trade';

export async function POST(request: Request) {
    const userId = await getUserIdFromRequest(request);
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!stocksEnabled()) return NextResponse.json({ error: 'Stocks are not enabled.' }, { status: 404 });
    const body = (await request.json().catch(() => ({}))) as {
        product?: Product;
        side?: Side;
        symbol?: string;
        amount?: string;
        currency?: AmountCurrency;
    };
    try {
        const result = await createIntent(userId, {
            product: body.product === 'savings' ? 'savings' : 'stock',
            side: body.side === 'sell' ? 'sell' : 'buy',
            symbol: typeof body.symbol === 'string' ? body.symbol : '',
            amount: typeof body.amount === 'string' ? body.amount.trim() : '',
            currency: body.currency === 'USD' || body.currency === 'TOKEN' ? body.currency : 'ZMW',
        });
        return NextResponse.json(result);
    } catch (err) {
        console.error('[stocks] intent', err);
        const mapped = tradeErrorStatus(err);
        return NextResponse.json({ error: mapped.message }, { status: mapped.status });
    }
}
