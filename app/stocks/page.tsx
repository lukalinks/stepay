'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { dash } from '@/lib/dashboard-ui';
import { money, Notice, StockLogo, tokenAmount } from '@/components/stocks/bits';
import { STOCK_ISSUER_NOTICE } from '@/lib/stocks/notices';

type Holding = {
    symbol: string;
    name: string;
    amount: string;
    priceUsd: string;
    valueUsd: string;
    valueZmw: string;
    allocation: number;
};

type Portfolio = {
    totalUsd: string;
    totalZmw: string;
    holdings: Holding[];
    mode: string;
};

type Order = { id: string; symbol: string; side: string; status: string; receiveAmount: string | null; createdAt: string; product: string };

export default function StocksHomePage() {
    const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
    const [orders, setOrders] = useState<Order[]>([]);
    const [savingsApy, setSavingsApy] = useState<string>('…');
    const [error, setError] = useState('');

    useEffect(() => {
        fetch('/api/stocks/portfolio')
            .then(async (res) => {
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Could not load portfolio');
                setPortfolio(data);
            })
            .catch((err) => setError(err.message));
        fetch('/api/stocks/orders')
            .then((res) => (res.ok ? res.json() : { orders: [] }))
            .then((data) => setOrders(data.orders ?? []))
            .catch(() => {});
        fetch('/api/stocks/savings')
            .then((res) => (res.ok ? res.json() : null))
            .then((data) => {
                if (!data) return;
                setSavingsApy(data.apy?.status === 'ok' ? `${data.apy.apyPercent}%` : 'APY unavailable');
            })
            .catch(() => setSavingsApy('APY unavailable'));
    }, []);

    if (error) {
        return <div className={dash.errorPanel}><p>{error}</p></div>;
    }
    if (!portfolio) return <div className={`h-64 ${dash.skeleton}`} />;

    return (
        <div className={dash.sectionGap}>
            <section className={dash.balanceHero}>
                <p className={dash.sectionLabel}>Portfolio</p>
                <p className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">{money(portfolio.totalUsd)}</p>
                <p className="mt-1 text-sm text-white/50">{money(portfolio.totalZmw, 'ZMW')} · {portfolio.mode === 'mock' ? 'Mock prices' : 'Live prices'}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                    <Link href="/stocks/markets" className={dash.cta}>Browse markets</Link>
                    <Link href="/dashboard/buy" className={dash.ctaSecondary}>Add USDC</Link>
                </div>
            </section>

            <div className="grid gap-4 lg:grid-cols-[1.4fr_0.8fr]">
                <section className={`${dash.card}`}>
                    <div className={dash.cardHeader}>
                        <div>
                            <h2 className={dash.cardTitle}>Holdings</h2>
                            <p className={dash.cardSubtitle}>Stock tokens already in this account</p>
                        </div>
                    </div>
                    {portfolio.holdings.length === 0 ? (
                        <div className="px-5 py-10 text-center">
                            <div className={dash.emptyIcon}><StockLogo symbol="US" size={36} /></div>
                            <p className="font-semibold text-white">No stock tokens yet</p>
                            <p className="mx-auto mt-1 max-w-xs text-xs text-white/40">Buy with the USDC already in your Stellar wallet. Cash in and cash out stay on the deposit and cash-out screens.</p>
                            <Link href="/stocks/markets" className={`${dash.cta} mt-4`}>See markets</Link>
                        </div>
                    ) : (
                        <ul>
                            {portfolio.holdings.map((holding) => (
                                <li key={holding.symbol} className="border-t border-white/[0.06] first:border-t-0">
                                    <Link href={`/stocks/${holding.symbol}`} className="flex items-center gap-3 px-4 py-3 hover:bg-white/[0.03] sm:px-5">
                                        <StockLogo symbol={holding.symbol} />
                                        <div className="min-w-0 flex-1">
                                            <p className="font-semibold text-white">{holding.symbol}</p>
                                            <p className="truncate text-xs text-white/40">{holding.name} · {tokenAmount(holding.amount)}</p>
                                        </div>
                                        <div className="text-right">
                                            <p className="font-semibold tabular-nums text-white">{money(holding.valueUsd)}</p>
                                            <p className="text-xs text-[var(--brand-accent)]">{holding.allocation.toFixed(0)}%</p>
                                        </div>
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    )}
                </section>

                <div className="space-y-4">
                    <section className={`${dash.panel} ${dash.panelPadding}`}>
                        <p className={dash.sectionLabel}>Allocation</p>
                        <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-white/[0.06]">
                            {portfolio.holdings.map((holding) => (
                                <span
                                    key={holding.symbol}
                                    className="h-full bg-[var(--brand-accent)]"
                                    style={{ width: `${Math.max(holding.allocation, 2)}%`, opacity: 0.45 + holding.allocation / 200 }}
                                    title={holding.symbol}
                                />
                            ))}
                        </div>
                        <ul className="mt-3 space-y-1 text-xs text-white/55">
                            {portfolio.holdings.slice(0, 5).map((holding) => (
                                <li key={holding.symbol} className="flex justify-between">
                                    <span>{holding.symbol}</span>
                                    <span>{holding.allocation.toFixed(1)}%</span>
                                </li>
                            ))}
                            {portfolio.holdings.length === 0 && <li>Nothing to allocate yet.</li>}
                        </ul>
                    </section>
                    <Link href="/stocks/savings" className={`${dash.panel} ${dash.panelPadding} block`}>
                        <p className={dash.sectionLabel}>Earn / Savings</p>
                        <p className="mt-2 text-2xl font-bold text-white">{savingsApy}</p>
                        <p className="mt-1 text-sm text-white/50">Ondo USDY on Stellar. Swap the USDC in your wallet. Not a Stepay deposit.</p>
                    </Link>
                </div>
            </div>

            <section className={dash.card}>
                <div className={dash.cardHeader}>
                    <h2 className={dash.cardTitle}>Recent orders</h2>
                    <Link href="/stocks/orders" className={dash.ctaGhost}>View all</Link>
                </div>
                {orders.length === 0 ? (
                    <p className="px-5 py-8 text-center text-sm text-white/40">No orders yet.</p>
                ) : (
                    <ul>
                        {orders.slice(0, 4).map((order) => (
                            <li key={order.id} className="flex items-center justify-between border-t border-white/[0.06] px-4 py-3 text-sm sm:px-5">
                                <span className="font-semibold text-white">{order.side} {order.symbol}</span>
                                <span className="text-white/45">{order.status.replaceAll('_', ' ')}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
            <Notice>{STOCK_ISSUER_NOTICE}</Notice>
        </div>
    );
}
