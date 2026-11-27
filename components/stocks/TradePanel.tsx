'use client';

import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { ConfirmStep } from '@/components/dashboard/ConfirmStep';
import { dash } from '@/lib/dashboard-ui';
import { confirmDeliveryHint } from '@/lib/confirm-ui';
import { runStockSignLoop } from '@/lib/stocks-client-flow';
import { STOCK_ELIGIBILITY_NOTICE, STOCK_ISSUER_NOTICE, SAVINGS_ELIGIBILITY_NOTICE, SAVINGS_ISSUER_NOTICE } from '@/lib/stocks/notices';
import { money, tokenAmount } from '@/components/stocks/bits';

type Product = 'stock' | 'savings';
type Side = 'buy' | 'sell';
type Currency = 'ZMW' | 'USD' | 'TOKEN';

type Quote = {
    payAmount: string;
    paySymbol: string;
    payCurrency: Currency;
    usdcAmount: string;
    receiveAmount: string;
    receiveSymbol: string;
    priceUsd: string;
    minReceive: string;
    slippageBps: number;
    partnerFeeBps: number;
    partnerFeeUsdc: string;
    route: string;
    routeReason: string;
};

type Eligibility = { status: 'ok' | 'required' | 'blocked'; reason?: string | null; notice?: string };

export function TradePanel({
    product,
    symbol,
    name,
    initialSide = 'buy',
}: {
    product: Product;
    symbol: string;
    name: string;
    initialSide?: Side;
}) {
    const [side, setSide] = useState<Side>(initialSide);
    const [currency, setCurrency] = useState<Currency>('ZMW');
    const [amount, setAmount] = useState('');
    const [quote, setQuote] = useState<Quote | null>(null);
    const [quoting, setQuoting] = useState(false);
    const [quoteError, setQuoteError] = useState('');
    const [eligibility, setEligibility] = useState<Eligibility | null>(null);
    const [showEligibility, setShowEligibility] = useState(false);
    const [notUs, setNotUs] = useState(false);
    const [accepted, setAccepted] = useState(false);
    const [step, setStep] = useState<'form' | 'confirm' | 'done'>('form');
    const [intentId, setIntentId] = useState('');
    const [code, setCode] = useState('');
    const [devCode, setDevCode] = useState<string | undefined>();
    const [deliveryHint, setDeliveryHint] = useState<string | undefined>();
    const [busy, setBusy] = useState(false);
    const [signing, setSigning] = useState(false);
    const [error, setError] = useState('');
    const [doneStatus, setDoneStatus] = useState('');

    const issuer = product === 'savings' ? SAVINGS_ISSUER_NOTICE : STOCK_ISSUER_NOTICE;
    const eligCopy = product === 'savings' ? SAVINGS_ELIGIBILITY_NOTICE : STOCK_ELIGIBILITY_NOTICE;
    const spendCurrency: Currency = side === 'sell' ? 'TOKEN' : currency === 'TOKEN' ? 'ZMW' : currency;

    useEffect(() => {
        fetch(`/api/stocks/eligibility?product=${product}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => data && setEligibility(data))
            .catch(() => {});
    }, [product]);

    useEffect(() => {
        const trimmed = amount.trim();
        if (!/^\d+(\.\d+)?$/.test(trimmed) || Number(trimmed) <= 0) return;
        const handle = setTimeout(() => {
            setQuoting(true);
            setQuoteError('');
            fetch('/api/stocks/quote', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    product,
                    side,
                    symbol,
                    amount: trimmed,
                    currency: spendCurrency,
                }),
            })
                .then(async (res) => {
                    const data = await res.json();
                    if (!res.ok) {
                        setQuote(null);
                        setQuoteError(data.error || 'No quote.');
                        return;
                    }
                    setQuote(data.quote);
                })
                .catch(() => setQuoteError('No quote.'))
                .finally(() => setQuoting(false));
        }, 280);
        return () => clearTimeout(handle);
    }, [amount, side, spendCurrency, symbol, product]);

    async function sendIntent() {
        setBusy(true);
        setError('');
        const res = await fetch('/api/stocks/intent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ product, side, symbol, amount: amount.trim(), currency: spendCurrency }),
        });
        const data = await res.json();
        setBusy(false);
        if (!res.ok) {
            setError(data.error || 'Could not start the trade.');
            return;
        }
        setIntentId(data.intentId);
        setDevCode(data.devConfirmCode);
        setDeliveryHint(confirmDeliveryHint(data));
        setQuote(data.summary);
        setStep('confirm');
    }

    async function review() {
        setError('');
        if (!quote) return;
        if (eligibility?.status === 'blocked') {
            setError(eligibility.reason || 'Not available in your country.');
            return;
        }
        if (eligibility?.status === 'required') {
            setShowEligibility(true);
            return;
        }
        await sendIntent();
    }

    async function acceptEligibility() {
        setBusy(true);
        setError('');
        const res = await fetch('/api/stocks/eligibility', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ product, notUsPerson: notUs, acceptedNotice: accepted }),
        });
        const data = await res.json();
        setBusy(false);
        if (!res.ok) {
            setError(data.error || 'Could not confirm eligibility.');
            return;
        }
        setEligibility(data);
        setShowEligibility(false);
        await sendIntent();
    }

    async function confirm() {
        setBusy(true);
        setError('');
        const result = await runStockSignLoop({
            confirmUrl: '/api/stocks/confirm',
            finalizeUrl: '/api/stocks/finalize',
            intentId,
            confirmCode: code,
            onSigning: () => setSigning(true),
        });
        setBusy(false);
        setSigning(false);
        if (!result.ok) {
            setError(result.error);
            return;
        }
        const order = (result.data.order ?? {}) as { status?: string };
        setDoneStatus(order.status || 'submitted');
        setStep('done');
    }

    if (step === 'done') {
        return (
            <div className={`${dash.panel} ${dash.panelPadding} text-center`}>
                <div className={dash.successIcon}>
                    <CheckCircle2 className="h-7 w-7" />
                </div>
                <h2 className={dash.heading}>Order {doneStatus.replaceAll('_', ' ')}</h2>
                <p className={dash.pageSubtitle}>
                    {quote ? `${side === 'buy' ? 'Buy' : 'Sell'} ${symbol} · ${tokenAmount(quote.receiveAmount)} ${quote.receiveSymbol}` : symbol}
                </p>
                <button type="button" className={`${dash.cta} mt-5`} onClick={() => { setStep('form'); setCode(''); setAmount(''); }}>
                    New order
                </button>
            </div>
        );
    }

    if (step === 'confirm' && quote) {
        return (
            <ConfirmStep
                title={signing ? 'Signing with your wallet' : 'Confirm this trade'}
                summary={
                    <div className="space-y-2">
                        <p>
                            {side === 'buy' ? 'Pay' : 'Sell'} <strong className="text-white">{quote.payAmount} {quote.paySymbol}</strong>
                            {quote.payCurrency !== 'TOKEN' && quote.paySymbol !== 'USDC' ? ` (${quote.usdcAmount} USDC)` : ''}
                        </p>
                        <p>
                            Receive about <strong className="text-white">{tokenAmount(quote.receiveAmount)} {quote.receiveSymbol}</strong>
                            {' '}· min {tokenAmount(quote.minReceive)}
                        </p>
                        <p>Price {money(quote.priceUsd)} · slippage {quote.slippageBps / 100}% · partner fee {quote.partnerFeeBps} bps ({quote.partnerFeeUsdc} USDC)</p>
                        <p>{quote.routeReason}</p>
                        <p>{issuer}</p>
                    </div>
                }
                confirmCode={code}
                onConfirmCodeChange={setCode}
                onConfirm={confirm}
                onCancel={() => { setStep('form'); setError(''); }}
                isLoading={busy}
                error={error}
                devHint={devCode}
                deliveryHint={deliveryHint}
            />
        );
    }

    return (
        <div className={`${dash.panel} ${dash.panelPadding} space-y-4`}>
            <div className="grid grid-cols-2 gap-2 rounded-full bg-white/[0.03] p-1">
                {(['buy', 'sell'] as Side[]).map((value) => (
                    <button
                        key={value}
                        type="button"
                        onClick={() => {
                            setSide(value);
                            if (value === 'sell') setCurrency('TOKEN');
                            else setCurrency((current) => (current === 'TOKEN' ? 'ZMW' : current));
                        }}
                        className={`min-h-[44px] rounded-full text-sm font-bold capitalize ${
                            side === value ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-contrast)]' : 'text-white/60'
                        }`}
                    >
                        {value}
                    </button>
                ))}
            </div>
            <div>
                <label className={dash.label} htmlFor="trade-amount">
                    {side === 'buy' ? `Amount of ${name}` : `${symbol} to sell`}
                </label>
                <div className="mt-1.5 flex gap-2">
                    <input
                        id="trade-amount"
                        inputMode="decimal"
                        value={amount}
                        onChange={(e) => {
                            const next = e.target.value.replace(/[^\d.]/g, '');
                            setAmount(next);
                            if (!/^\d+(\.\d+)?$/.test(next) || Number(next) <= 0) {
                                setQuote(null);
                                setQuoteError('');
                            }
                        }}
                        placeholder={side === 'buy' ? '250' : '0.10'}
                        className={dash.input}
                    />
                    {side === 'buy' ? (
                        <div className="flex rounded-full border border-white/[0.08] p-1">
                            {(['ZMW', 'USD'] as Currency[]).map((value) => (
                                <button
                                    key={value}
                                    type="button"
                                    onClick={() => setCurrency(value)}
                                    className={`rounded-full px-3 text-xs font-bold ${currency === value ? 'bg-white/10 text-white' : 'text-white/40'}`}
                                >
                                    {value}
                                </button>
                            ))}
                        </div>
                    ) : (
                        <span className="inline-flex items-center px-3 text-sm font-semibold text-white/50">{symbol}</span>
                    )}
                </div>
            </div>
            <div className={`${dash.panelInset} space-y-1.5 p-3 text-sm`}>
                {quoting && <p className="flex items-center gap-2 text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Quoting</p>}
                {quoteError && <p className="text-red-300">{quoteError}</p>}
                {quote && !quoting && (
                    <>
                        <p className="flex justify-between"><span className="text-white/45">You pay</span><span>{quote.payAmount} {quote.paySymbol}</span></p>
                        <p className="flex justify-between"><span className="text-white/45">USDC</span><span>{quote.usdcAmount}</span></p>
                        <p className="flex justify-between"><span className="text-white/45">You receive</span><span>{tokenAmount(quote.receiveAmount)} {quote.receiveSymbol}</span></p>
                        <p className="flex justify-between"><span className="text-white/45">Min after slippage</span><span>{tokenAmount(quote.minReceive)}</span></p>
                        <p className="flex justify-between"><span className="text-white/45">Partner fee</span><span>{quote.partnerFeeBps} bps</span></p>
                    </>
                )}
            </div>
            {showEligibility && (
                <div className={`${dash.panelInset} space-y-3 p-3`}>
                    <p className="text-sm text-white/70">{eligCopy}</p>
                    <p className="text-xs text-white/45">{issuer}</p>
                    <label className="flex items-start gap-2 text-sm text-white/80">
                        <input type="checkbox" checked={notUs} onChange={(e) => setNotUs(e.target.checked)} className="mt-1" />
                        I am not a US person, and I am not in the United States.
                    </label>
                    <label className="flex items-start gap-2 text-sm text-white/80">
                        <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} className="mt-1" />
                        I understand the issuer notice and that this is not a bank deposit or a company share.
                    </label>
                    <button type="button" className={dash.ctaFull} disabled={busy || !notUs || !accepted} onClick={acceptEligibility}>
                        Continue
                    </button>
                </div>
            )}
            {error && <p className={dash.formError}>{error}</p>}
            {eligibility?.status === 'blocked' && <p className={dash.formWarning}>{eligibility.reason}</p>}
            <button type="button" className={dash.ctaFull} disabled={!quote || busy || eligibility?.status === 'blocked'} onClick={review}>
                {busy ? 'Preparing…' : 'Review and confirm'}
            </button>
            <p className={dash.hint}>{issuer}</p>
        </div>
    );
}
