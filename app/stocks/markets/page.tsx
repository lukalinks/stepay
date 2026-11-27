'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { dash } from '@/lib/dashboard-ui';
import { changeClass, formatChange, money, Sparkline, StockLogo } from '@/components/stocks/bits';

type Market = {
    symbol: string;
    name: string;
    priceUsd: number | null;
    change24h: number | null;
    sparkline: number[];
};

export default function MarketsPage() {
    const [markets, setMarkets] = useState<Market[] | null>(null);
    const [query, setQuery] = useState('');
    const [error, setError] = useState('');

    useEffect(() => {
        fetch('/api/stocks/markets')
            .then(async (res) => {
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Could not load markets');
                setMarkets(data.markets);
            })
            .catch((err) => setError(err.message));
    }, []);

    const visible = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!markets) return [];
        if (!q) return markets;
        return markets.filter((m) => m.symbol.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
    }, [markets, query]);

    if (error) return <div className={dash.errorPanel}><p>{error}</p></div>;
    if (!markets) return <div className={`h-64 ${dash.skeleton}`} />;

    return (
        <div className={dash.sectionGap}>
            <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search ticker or company"
                className={dash.input}
                aria-label="Search markets"
            />
            {visible.length === 0 ? (
                <div className={`${dash.panel} px-6 py-12 text-center`}>
                    <p className="font-semibold text-white">No matches</p>
                    <p className="mt-1 text-sm text-white/40">Try AAPL, NVDA, or an ETF like SPY.</p>
                </div>
            ) : (
                <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {visible.map((market) => {
                        const up = (market.change24h ?? 0) >= 0;
                        return (
                            <li key={market.symbol}>
                                <Link href={`/stocks/${market.symbol}`} className={`${dash.panel} flex items-center gap-3 p-3.5 sm:p-4`}>
                                    <StockLogo symbol={market.symbol} size={44} />
                                    <div className="min-w-0 flex-1">
                                        <p className="font-semibold text-white">{market.symbol}</p>
                                        <p className="truncate text-xs text-white/40">{market.name}</p>
                                    </div>
                                    <Sparkline values={market.sparkline} positive={up} />
                                    <div className="w-[5.5rem] text-right">
                                        <p className="font-semibold tabular-nums text-white">{market.priceUsd == null ? '—' : money(market.priceUsd)}</p>
                                        <p className={`text-xs font-semibold ${changeClass(market.change24h)}`}>{formatChange(market.change24h)}</p>
                                    </div>
                                </Link>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}
