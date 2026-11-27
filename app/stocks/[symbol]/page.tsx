'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { dash } from '@/lib/dashboard-ui';
import { changeClass, formatChange, money, Notice, PriceChart, StockLogo } from '@/components/stocks/bits';
import { STOCK_ISSUER_NOTICE } from '@/lib/stocks/notices';

type Detail = {
    market: {
        symbol: string;
        name: string;
        priceUsd: number | null;
        change24h: number | null;
        decimals: number;
        address: string;
    };
    candles: { close: number; timestamp: number }[];
};

const RANGES = ['1D', '1W', '1M'];

export default function StockDetailPage() {
    const params = useParams<{ symbol: string }>();
    const symbol = String(params.symbol || '').toUpperCase();
    const [range, setRange] = useState('1D');
    const [detail, setDetail] = useState<Detail | null>(null);
    const [loadedFor, setLoadedFor] = useState('');
    const [error, setError] = useState('');

    useEffect(() => {
        let cancel = false;
        fetch(`/api/stocks/markets/${symbol}?range=${range}`)
            .then(async (res) => {
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Not found');
                if (cancel) return;
                setDetail(data);
                setLoadedFor(`${symbol}:${range}`);
            })
            .catch((err) => {
                if (!cancel) setError(err.message);
            });
        return () => {
            cancel = true;
        };
    }, [symbol, range]);

    const visible = loadedFor === `${symbol}:${range}` ? detail : null;

    if (error) return <div className={dash.errorPanel}><p>{error}</p></div>;
    if (!visible) return <div className={`h-80 ${dash.skeleton}`} />;
    const market = visible.market;

    return (
        <div className="grid gap-4 lg:grid-cols-[1.5fr_0.8fr]">
            <section className={`${dash.panel} overflow-hidden`}>
                <div className="flex items-start gap-3 p-4 sm:p-5">
                    <StockLogo symbol={market.symbol} size={48} />
                    <div className="min-w-0 flex-1">
                        <p className={dash.sectionLabel}>{market.name}</p>
                        <p className="text-3xl font-bold tracking-tight text-white">{market.priceUsd == null ? '—' : money(market.priceUsd)}</p>
                        <p className={`text-sm font-semibold ${changeClass(market.change24h)}`}>{formatChange(market.change24h)} today</p>
                    </div>
                </div>
                <div className="flex gap-2 px-4 sm:px-5">
                    {RANGES.map((item) => (
                        <button
                            key={item}
                            type="button"
                            onClick={() => setRange(item)}
                            className={`rounded-full px-3 py-1 text-xs font-bold ${range === item ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-contrast)]' : 'text-white/45'}`}
                        >
                            {item}
                        </button>
                    ))}
                </div>
                <PriceChart points={visible.candles} />
            </section>
            <aside className="space-y-4">
                <section className={`${dash.panel} ${dash.panelPadding} space-y-3`}>
                    <h2 className={dash.heading}>Stats</h2>
                    <p className="flex justify-between text-sm"><span className="text-white/45">Network</span><span>Stellar</span></p>
                    <p className="flex justify-between text-sm"><span className="text-white/45">Decimals</span><span>{market.decimals}</span></p>
                    <p className="flex justify-between text-sm"><span className="text-white/45">Pays with</span><span>USDC</span></p>
                    <p className="break-all text-xs text-white/35">{market.address}</p>
                    <div className="grid grid-cols-2 gap-2 pt-2">
                        <Link href={`/stocks/${market.symbol}/trade`} className={dash.ctaFull}>Buy</Link>
                        <Link href={`/stocks/${market.symbol}/trade?side=sell`} className={dash.ctaSecondary}>Sell</Link>
                    </div>
                </section>
                <Notice>{STOCK_ISSUER_NOTICE}</Notice>
            </aside>
        </div>
    );
}
