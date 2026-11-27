'use client';

import { useEffect, useState } from 'react';
import DashboardLayout from '@/app/dashboard/layout';
import { DisabledStocks, StocksSubnav } from '@/components/stocks/bits';
import { dash } from '@/lib/dashboard-ui';

export default function StocksLayout({ children }: { children: React.ReactNode }) {
    const [enabled, setEnabled] = useState<boolean | null>(null);

    useEffect(() => {
        fetch('/api/stocks/config')
            .then((res) => (res.ok ? res.json() : { enabled: false }))
            .then((data) => setEnabled(Boolean(data.enabled)))
            .catch(() => setEnabled(false));
    }, []);

    return (
        <DashboardLayout>
            {enabled === null ? (
                <div className={`h-40 ${dash.skeleton}`} />
            ) : enabled ? (
                <>
                    <StocksSubnav />
                    {children}
                </>
            ) : (
                <DisabledStocks />
            )}
        </DashboardLayout>
    );
}
