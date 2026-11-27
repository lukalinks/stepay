'use client';

import { useEffect, useState } from 'react';
import { dash } from '@/lib/dashboard-ui';
import { money, Notice, StockLogo, tokenAmount } from '@/components/stocks/bits';
import { TradePanel } from '@/components/stocks/TradePanel';
import { SAVINGS_ELIGIBILITY_NOTICE } from '@/lib/stocks/notices';

type Savings = {
    balance: string;
    usdcBalance: string;
    priceUsd: string | null;
    valueUsd: string | null;
    accruedUsd: string | null;
    valueZmw: string | null;
    apy: { apyPercent: number | null; status: 'ok' | 'unavailable'; source: string };
    route: string;
    routeReason: string;
    issuer: string;
    mode: string;
};

export default function SavingsPage() {
    const [data, setData] = useState<Savings | null>(null);
    const [error, setError] = useState('');

    useEffect(() => {
        fetch('/api/stocks/savings')
            .then(async (res) => {
                const json = await res.json();
                if (!res.ok) throw new Error(json.error || 'Could not load savings');
                setData(json);
            })
            .catch((err) => setError(err.message));
    }, []);

    if (error) return <div className={dash.errorPanel}><p>{error}</p></div>;
    if (!data) return <div className={`h-64 ${dash.skeleton}`} />;

    const apy = data.apy.status === 'ok' && data.apy.apyPercent != null ? `${data.apy.apyPercent}%` : 'APY unavailable';

    return (
        <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
            <section className={dash.balanceHero}>
                <div className="flex items-center gap-3">
                    <StockLogo symbol="USDY" size={48} />
                    <div>
                        <p className={dash.sectionLabel}>Earn / Savings</p>
                        <h2 className="text-xl font-bold text-white">Ondo USDY</h2>
                    </div>
                </div>
                <p className="mt-4 text-4xl font-bold tracking-tight text-[var(--brand-accent)]">{apy}</p>
                <p className="mt-1 text-xs text-white/40">From {data.apy.source}. {data.mode === 'mock' ? 'Balances below are from mock fills.' : 'Balance is the USDY trustline on your wallet.'}</p>
                <div className="mt-5 grid grid-cols-2 gap-3">
                    <div className={dash.statCard}>
                        <p className={dash.statLabel}>USDY</p>
                        <p className="text-xl font-bold text-white">{tokenAmount(data.balance)}</p>
                    </div>
                    <div className={dash.statCard}>
                        <p className={dash.statLabel}>Value</p>
                        <p className="text-xl font-bold text-white">{data.valueUsd ? money(data.valueUsd) : '—'}</p>
                        <p className="text-xs text-white/40">{data.valueZmw ? money(data.valueZmw, 'ZMW') : ''}</p>
                    </div>
                    <div className={dash.statCard}>
                        <p className={dash.statLabel}>Accrued</p>
                        <p className="text-xl font-bold text-white">{data.accruedUsd ? money(data.accruedUsd) : '—'}</p>
                    </div>
                    <div className={dash.statCard}>
                        <p className={dash.statLabel}>USDC</p>
                        <p className="text-xl font-bold text-white">{data.mode === 'live' ? tokenAmount(data.usdcBalance) : 'In wallet'}</p>
                    </div>
                </div>
                <p className="mt-4 text-sm text-white/55">{data.routeReason}</p>
                <p className="mt-2 break-all text-xs text-white/30">Issuer {data.issuer}</p>
            </section>
            <div className="space-y-4">
                <TradePanel product="savings" symbol="USDY" name="USDY" />
                <Notice>{SAVINGS_ELIGIBILITY_NOTICE}</Notice>
            </div>
        </div>
    );
}
