'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { dash } from '@/lib/dashboard-ui';

export function money(value: string | number | null | undefined, currency: 'USD' | 'ZMW' = 'USD'): string {
    if (value == null || value === '') return '—';
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) return '—';
    if (currency === 'ZMW') {
        return `K${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: n < 10 ? 4 : 2 });
}

export function tokenAmount(value: string | number | null | undefined): string {
    if (value == null || value === '') return '—';
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

export function StockLogo({ symbol, size = 40 }: { symbol: string; size?: number }) {
    return (
        <span
            className="inline-flex shrink-0 items-center justify-center rounded-full bg-[var(--brand-accent-muted)] font-bold tracking-tight text-[var(--brand-accent)] ring-1 ring-[var(--brand-accent-border)]"
            style={{ width: size, height: size, fontSize: Math.max(11, size * 0.32) }}
            aria-hidden
        >
            {symbol.slice(0, 3)}
        </span>
    );
}

export function Sparkline({ values, positive }: { values: number[]; positive?: boolean }) {
    if (values.length < 2) {
        return <span className="block h-8 w-[4.5rem] rounded bg-white/[0.04]" />;
    }
    const min = Math.min(...values);
    const max = Math.max(...values);
    const d = values
        .map((v, i) => {
            const x = (i / (values.length - 1)) * 100;
            const y = max === min ? 50 : 8 + (1 - (v - min) / (max - min)) * 84;
            return `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`;
        })
        .join(' ');
    const stroke = positive === false ? '#e7b4b4' : '#C9A962';
    return (
        <svg viewBox="0 0 100 100" className="h-8 w-[4.5rem]" aria-hidden>
            <path d={d} fill="none" stroke={stroke} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

export function PriceChart({ points }: { points: { close: number }[] }) {
    if (points.length < 2) {
        return <div className="flex h-48 items-center justify-center text-sm text-white/40">No candles for this range yet.</div>;
    }
    const values = points.map((p) => p.close);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const coords = values.map((v, i) => {
        const x = (i / (values.length - 1)) * 100;
        const y = max === min ? 50 : 8 + (1 - (v - min) / (max - min)) * 84;
        return [x, y] as const;
    });
    const line = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join(' ');
    const area = `${line} L100 100 L0 100 Z`;
    return (
        <svg viewBox="0 0 100 100" className="h-52 w-full sm:h-64" preserveAspectRatio="none" role="img" aria-label="Price chart">
            <defs>
                <linearGradient id="stockFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#C9A962" stopOpacity="0.35" />
                    <stop offset="100%" stopColor="#C9A962" stopOpacity="0" />
                </linearGradient>
            </defs>
            <path d={area} fill="url(#stockFill)" />
            <path d={line} fill="none" stroke="#C9A962" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        </svg>
    );
}

const LINKS = [
    { href: '/stocks', label: 'Portfolio' },
    { href: '/stocks/markets', label: 'Markets' },
    { href: '/stocks/savings', label: 'Savings' },
    { href: '/stocks/orders', label: 'Orders' },
];

export function StocksSubnav() {
    const pathname = usePathname();
    return (
        <nav className="mb-4 flex gap-1 overflow-x-auto rounded-full border border-white/[0.08] bg-white/[0.03] p-1" aria-label="Stocks">
            {LINKS.map((link) => {
                const active =
                    link.href === '/stocks'
                        ? pathname === '/stocks'
                        : pathname === link.href || pathname.startsWith(`${link.href}/`);
                return (
                    <Link
                        key={link.href}
                        href={link.href}
                        className={`whitespace-nowrap rounded-full px-3.5 py-2 text-sm font-semibold ${
                            active ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-contrast)]' : 'text-white/60 hover:text-white'
                        }`}
                    >
                        {link.label}
                    </Link>
                );
            })}
        </nav>
    );
}

export function Notice({ children }: { children: React.ReactNode }) {
    return <p className="text-xs leading-relaxed text-white/45">{children}</p>;
}

export function DisabledStocks() {
    return (
        <div className={`${dash.panel} ${dash.panelPadding} text-center`}>
            <h2 className={dash.heading}>Stocks are turned off</h2>
            <p className={`${dash.pageSubtitle} mx-auto`}>
                Set STOCKS_ENABLED=true to open tokenized stocks and USDY savings. The default is off, and live trading stays on mock until you choose otherwise.
            </p>
        </div>
    );
}

export function changeClass(value: number | null | undefined): string {
    if (value == null) return 'text-white/40';
    return value >= 0 ? 'text-[var(--brand-accent)]' : 'text-red-300';
}

export function formatChange(value: number | null | undefined): string {
    if (value == null || !Number.isFinite(value)) return '—';
    const sign = value > 0 ? '+' : '';
    return `${sign}${value.toFixed(2)}%`;
}
