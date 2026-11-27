import { parseOndoUsdyApy, USDY_PRODUCT_URL } from '@/lib/stocks/usdy';

export type ApyQuote = {
    apyPercent: number | null;
    source: string;
    status: 'ok' | 'unavailable';
};

let cache: { at: number; value: ApyQuote } | null = null;

/** Read the APY Ondo prints on its USDY page. Missing or blocked pages stay "unavailable". */
export async function getUsdyApy(): Promise<ApyQuote> {
    if (cache && Date.now() - cache.at < 10 * 60 * 1000) return cache.value;
    const unavailable: ApyQuote = { apyPercent: null, source: USDY_PRODUCT_URL, status: 'unavailable' };
    try {
        const response = await fetch(USDY_PRODUCT_URL, {
            headers: { accept: 'text/html', 'user-agent': 'StepayStocks/1.0' },
            signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) {
            cache = { at: Date.now(), value: unavailable };
            return unavailable;
        }
        const apyPercent = parseOndoUsdyApy(await response.text());
        const value: ApyQuote =
            apyPercent == null ? unavailable : { apyPercent, source: USDY_PRODUCT_URL, status: 'ok' };
        cache = { at: Date.now(), value };
        return value;
    } catch {
        return unavailable;
    }
}
