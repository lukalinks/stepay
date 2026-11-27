'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { dash } from '@/lib/dashboard-ui';

type Order = {
    id: string;
    product: string;
    side: string;
    symbol: string;
    status: string;
    payAmount: string;
    payCurrency: string;
    receiveAmount: string | null;
    createdAt: string;
    route: string;
};

export default function OrdersPage() {
    const [orders, setOrders] = useState<Order[] | null>(null);
    const [error, setError] = useState('');

    useEffect(() => {
        fetch('/api/stocks/orders')
            .then(async (res) => {
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Could not load orders');
                setOrders(data.orders);
            })
            .catch((err) => setError(err.message));
    }, []);

    if (error) return <div className={dash.errorPanel}><p>{error}</p></div>;
    if (!orders) return <div className={`h-40 ${dash.skeleton}`} />;

    if (orders.length === 0) {
        return (
            <div className={`${dash.panel} px-6 py-12 text-center`}>
                <p className="font-semibold text-white">No orders yet</p>
                <p className="mt-1 text-sm text-white/40">A quote becomes an order after you confirm the email code and your wallet signs.</p>
                <Link href="/stocks/markets" className={`${dash.cta} mt-4`}>Browse markets</Link>
            </div>
        );
    }

    return (
        <ul className={`${dash.card} divide-y divide-white/[0.06]`}>
            {orders.map((order) => (
                <li key={order.id} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                    <div>
                        <p className="font-semibold text-white capitalize">{order.side} {order.symbol}</p>
                        <p className="text-xs text-white/40">
                            {order.product} · {order.route} · {new Date(order.createdAt).toLocaleString()}
                        </p>
                    </div>
                    <div className="text-left sm:text-right">
                        <p className="text-sm text-white">{order.payAmount} {order.payCurrency}</p>
                        <p className="text-xs font-semibold text-[var(--brand-accent)]">{order.status.replaceAll('_', ' ')}</p>
                    </div>
                </li>
            ))}
        </ul>
    );
}
