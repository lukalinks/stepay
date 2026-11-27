'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { TradePanel } from '@/components/stocks/TradePanel';
import { dash } from '@/lib/dashboard-ui';
import { money, StockLogo } from '@/components/stocks/bits';

function TradeBody() {
    const params = useParams<{ symbol: string }>();
    const search = useSearchParams();
    const symbol = String(params.symbol || '').toUpperCase();
    const [name, setName] = useState(symbol);
    const [price, setPrice] = useState<number | null>(null);

    useEffect(() => {
        fetch(`/api/stocks/markets/${symbol}?range=1D`)
            .then((res) => (res.ok ? res.json() : null))
            .then((data) => {
                if (!data?.market) return;
                setName(data.market.name);
                setPrice(data.market.priceUsd);
            })
            .catch(() => {});
    }, [symbol]);

    return (
        <div className="mx-auto grid max-w-3xl items-start gap-4 lg:grid-cols-[0.9fr_1.1fr]">
            <section className={`${dash.panel} ${dash.panelPadding}`}>
                <div className="flex items-center gap-3">
                    <StockLogo symbol={symbol} size={52} />
                    <div>
                        <p className={dash.sectionLabel}>{name}</p>
                        <p className="text-2xl font-bold text-white">{price == null ? '—' : money(price)}</p>
                        <p className="text-xs text-white/40">{search.get('side') === 'sell' ? 'Sell for USDC' : 'Buy with USDC'}</p>
                    </div>
                </div>
            </section>
            <TradePanel product="stock" symbol={symbol} name={name} initialSide={search.get('side') === 'sell' ? 'sell' : 'buy'} />
        </div>
    );
}

export default function TradePage() {
    return (
        <Suspense fallback={<div className={`h-64 ${dash.skeleton}`} />}>
            <TradeBody />
        </Suspense>
    );
}
