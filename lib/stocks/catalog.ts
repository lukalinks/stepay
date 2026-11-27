import catalog from './catalog-data.json';

export type CatalogStock = {
    symbol: string;
    name: string;
    address: string;
    decimals: number;
    priceUsd: number;
};

export const CATALOG: CatalogStock[] = catalog as CatalogStock[];

export const STELLAR_USDC_SAC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';

export function findCatalogStock(symbol: string): CatalogStock | null {
    return CATALOG.find((s) => s.symbol === symbol.toUpperCase()) ?? null;
}

function hashSymbol(symbol: string): number {
    let h = 2166136261;
    for (let i = 0; i < symbol.length; i++) {
        h ^= symbol.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

/** Deterministic mock 24h move, in percent, between about -3.5 and +4.2. */
export function mockChangePercent(symbol: string): number {
    const span = (hashSymbol(symbol) % 771) - 350;
    return Math.round(span) / 100;
}

export function mockSparkline(symbol: string, points = 24): number[] {
    const stock = findCatalogStock(symbol);
    if (!stock) return [];
    const change = mockChangePercent(symbol) / 100;
    const start = stock.priceUsd / (1 + change);
    const seed = hashSymbol(symbol);
    const values: number[] = [];
    for (let i = 0; i < points; i++) {
        const t = points === 1 ? 1 : i / (points - 1);
        const wave = Math.sin((seed % 12) + i / 3) * stock.priceUsd * 0.004;
        values.push(start + (stock.priceUsd - start) * t + wave);
    }
    values[values.length - 1] = stock.priceUsd;
    return values;
}

export function mockCandles(symbol: string, points = 48): { timestamp: number; open: number; high: number; low: number; close: number }[] {
    const line = mockSparkline(symbol, points);
    const now = Math.floor(Date.now() / 1000);
    const step = 3600;
    return line.map((close, i) => {
        const open = i === 0 ? close : line[i - 1];
        return {
            timestamp: now - (line.length - i) * step,
            open,
            high: Math.max(open, close) * 1.002,
            low: Math.min(open, close) * 0.998,
            close,
        };
    });
}
