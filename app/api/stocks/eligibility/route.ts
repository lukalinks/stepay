import { NextResponse } from 'next/server';
import { getUserIdFromRequest } from '@/lib/auth';
import { stocksEnabled } from '@/lib/stocks/config';
import { acceptEligibility, getEligibility, tradeErrorStatus, type Product } from '@/lib/stocks/trade';

function productOf(value: string | null): Product {
    return value === 'savings' ? 'savings' : 'stock';
}

export async function GET(request: Request) {
    const userId = await getUserIdFromRequest(request);
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!stocksEnabled()) return NextResponse.json({ error: 'Stocks are not enabled.' }, { status: 404 });
    const product = productOf(new URL(request.url).searchParams.get('product'));
    try {
        return NextResponse.json(await getEligibility(userId, product));
    } catch (err) {
        const mapped = tradeErrorStatus(err);
        return NextResponse.json({ error: mapped.message }, { status: mapped.status });
    }
}

export async function POST(request: Request) {
    const userId = await getUserIdFromRequest(request);
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!stocksEnabled()) return NextResponse.json({ error: 'Stocks are not enabled.' }, { status: 404 });
    const body = (await request.json().catch(() => ({}))) as {
        product?: string;
        notUsPerson?: boolean;
        acceptedNotice?: boolean;
    };
    try {
        const result = await acceptEligibility(userId, productOf(body.product ?? null), body);
        return NextResponse.json(result);
    } catch (err) {
        const mapped = tradeErrorStatus(err);
        return NextResponse.json({ error: mapped.message }, { status: mapped.status });
    }
}
