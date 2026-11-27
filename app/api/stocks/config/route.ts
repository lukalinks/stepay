import { NextResponse } from 'next/server';
import { getUserIdFromRequest } from '@/lib/auth';
import { stocksEnabled, stocksMode, partnerFeeBps, DEFAULT_SLIPPAGE_BPS } from '@/lib/stocks/config';
import { SAVINGS_ISSUER_NOTICE, STOCK_ISSUER_NOTICE } from '@/lib/stocks/notices';
import { chooseSavingsRoute } from '@/lib/stocks/usdy';

export async function GET(request: Request) {
    const userId = await getUserIdFromRequest(request);
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const mode = stocksMode();
    return NextResponse.json({
        enabled: stocksEnabled(),
        mode,
        slippageBps: DEFAULT_SLIPPAGE_BPS,
        partnerFeeBps: partnerFeeBps(),
        notices: { stocks: STOCK_ISSUER_NOTICE, savings: SAVINGS_ISSUER_NOTICE },
        savingsRoute: chooseSavingsRoute([{ chain: 'sui', symbol: 'USDY' }]),
    });
}
