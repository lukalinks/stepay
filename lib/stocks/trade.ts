import postgres from 'postgres';
import { sql } from '@/lib/db';
import { deliverConfirmCode } from '@/lib/confirm-delivery';
import { getRates } from '@/lib/rates';
import { prepareOutboundRequest } from '@/lib/security-guards';
import { auditSign, getUserWalletSecret } from '@/lib/signer';
import { generateConfirmCode, hashConfirmCode } from '@/lib/wallet-crypto';
import { hasServerStoredSecret } from '@/lib/wallet-custody';
import { getUsdyApy } from '@/lib/stocks/apy';
import {
    CATALOG,
    findCatalogStock,
    mockCandles,
    mockChangePercent,
    mockSparkline,
    STELLAR_USDC_SAC,
} from '@/lib/stocks/catalog';
import {
    assertLiveStocksAllowed,
    DEFAULT_SLIPPAGE_BPS,
    partnerFeeBps,
    stocksMode,
    type StocksMode,
} from '@/lib/stocks/config';
import {
    applySlippageBps,
    compareHuman,
    DecimalError,
    divideHuman,
    feeFromBps,
    fromSmallestUnit,
    multiplyHuman,
    subtractHuman,
    toSmallestUnit,
} from '@/lib/stocks/decimals';
import { savingsEligibility, stockEligibility, type EligibilityDecision } from '@/lib/stocks/eligibility';
import {
    buildPathPaymentXdr,
    buildTrustlineXdr,
    classicBalance,
    hasTrustline,
    loadClassicBalances,
    readSacBalance,
    signAndSubmitXdr,
    strictSendQuote,
    usdcAsset,
    usdyAsset,
} from '@/lib/stocks/horizon';
import { SAVINGS_ELIGIBILITY_NOTICE, SAVINGS_ISSUER_NOTICE, STOCK_ELIGIBILITY_NOTICE, STOCK_ISSUER_NOTICE } from '@/lib/stocks/notices';
import { advanceMockPipeline, isTerminal, transition, type OrderStatus } from '@/lib/stocks/order-state';
import { SodaxApiError, SodaxClient, type SodaxToken, type SwapBody } from '@/lib/stocks/sodax-client';
import { chooseSavingsRoute, MOCK_USDY_USDC_PRICE, USDY_CODE, USDY_ISSUER, USDY_SAC } from '@/lib/stocks/usdy';

export class TradeError extends Error {
    status: number;
    constructor(message: string, status = 400) {
        super(message);
        this.name = 'TradeError';
        this.status = status;
    }
}

export type Product = 'stock' | 'savings';
export type Side = 'buy' | 'sell';
export type AmountCurrency = 'ZMW' | 'USD' | 'TOKEN';

export type QuoteSnapshot = {
    product: Product;
    side: Side;
    symbol: string;
    name: string;
    payAmount: string;
    paySymbol: string;
    payCurrency: AmountCurrency;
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
    inputSmallest: string;
    outputSmallest: string;
    minOutputSmallest: string;
    tokenAddress: string;
    tokenDecimals: number;
    usdcAddress: string;
};

type OrderRow = {
    id: string;
    user_id: string;
    product: Product;
    side: Side;
    symbol: string;
    token_address: string;
    token_decimals: number;
    input_symbol: string;
    output_symbol: string;
    amount_input: string;
    amount_currency: AmountCurrency;
    input_smallest: string;
    quoted_output_smallest: string | null;
    min_output_smallest: string | null;
    output_human: string | null;
    price_usd: string | null;
    slippage_bps: number;
    partner_fee_bps: number;
    status: OrderStatus;
    mode: StocksMode;
    route: string;
    quote_json: QuoteSnapshot | null;
    intent_json: Record<string, unknown> | null;
    unsigned_xdr: string | null;
    tx_hash: string | null;
    error_message: string | null;
    confirm_code_hash: string | null;
    confirm_attempts: number;
    confirm_expires_at: string | null;
    created_at: string;
    updated_at: string;
};

const SPREAD = '1.003';
const SPREAD_OUT = '0.997';

function mode(): StocksMode {
    const value = stocksMode();
    if (value === 'live') assertLiveStocksAllowed();
    return value;
}

function asQuote(value: unknown): QuoteSnapshot {
    if (!value || typeof value !== 'object') throw new TradeError('This order has no quote. Start again.');
    return value as QuoteSnapshot;
}

function publicOrder(row: OrderRow) {
    return {
        id: row.id,
        product: row.product,
        side: row.side,
        symbol: row.symbol,
        status: row.status,
        mode: row.mode,
        route: row.route,
        payAmount: row.amount_input,
        payCurrency: row.amount_currency,
        receiveAmount: row.output_human,
        priceUsd: row.price_usd,
        txHash: row.tx_hash,
        error: row.error_message,
        quote: row.quote_json,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

async function userWallet(userId: string): Promise<{ publicKey: string; country: string }> {
    const rows = await sql`
        SELECT wallet_public, country_code FROM users WHERE id = ${userId} LIMIT 1
    `;
    const row = rows[0] as { wallet_public?: string; country_code?: string } | undefined;
    if (!row?.wallet_public) throw new TradeError('Wallet not found.', 404);
    return { publicKey: row.wallet_public, country: row.country_code || 'ZM' };
}

async function zmwPerUsdc(): Promise<string> {
    const rates = await getRates();
    const rate = Number(rates.usdc_sell);
    if (!Number.isFinite(rate) || rate <= 0) return '25';
    return rate.toFixed(4);
}

function feeOnUsdc(usdcAmount: string, bps: number): { fee: string; net: string } {
    const smallest = toSmallestUnit(usdcAmount);
    const feeSmallest = feeFromBps(smallest, bps);
    const fee = fromSmallestUnit(feeSmallest);
    const net = subtractHuman(usdcAmount, fee);
    return { fee, net };
}

function snapshot(partial: QuoteSnapshot): QuoteSnapshot {
    return partial;
}

let tokenCache: { at: number; tokens: SodaxToken[] } | null = null;

async function liveTokens(): Promise<SodaxToken[]> {
    if (tokenCache && Date.now() - tokenCache.at < 60_000) return tokenCache.tokens;
    const tokens = await new SodaxClient().listTokens();
    tokenCache = { at: Date.now(), tokens };
    return tokens;
}

async function oraclePriceMap(): Promise<Map<string, number[]>> {
    const response = await fetch('https://api.sodax.com/v1/intent/oracle', { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return new Map();
    const payload = (await response.json()) as { symbol?: string; priceUsd?: number }[];
    const map = new Map<string, number[]>();
    if (!Array.isArray(payload)) return map;
    for (const item of payload) {
        const symbol = String(item.symbol ?? '').toUpperCase();
        const price = Number(item.priceUsd);
        if (!symbol || !Number.isFinite(price) || price <= 0) continue;
        const list = map.get(symbol) ?? [];
        list.push(price);
        map.set(symbol, list);
    }
    return map;
}

function pickOraclePrice(symbol: string, prices: number[] | undefined): number | null {
    if (!prices?.length) return null;
    const known = findCatalogStock(symbol)?.priceUsd;
    if (known) {
        const near = prices.filter((p) => p > known * 0.5 && p < known * 1.5);
        if (near.length) return near[near.length - 1];
    }
    const sane = prices.filter((p) => p > 0.2 && p < 20_000);
    return sane.at(-1) ?? null;
}

export async function listMarkets() {
    const current = mode();
    if (current === 'mock') {
        return CATALOG.map((stock) => ({
            symbol: stock.symbol,
            name: stock.name,
            address: stock.address,
            decimals: stock.decimals,
            priceUsd: stock.priceUsd,
            change24h: mockChangePercent(stock.symbol),
            sparkline: mockSparkline(stock.symbol),
            network: 'stellar' as const,
        }));
    }
    const [tokens, prices] = await Promise.all([liveTokens(), oraclePriceMap()]);
    return tokens
        .filter((t) => t.chain === 'stellar' && t.isRwa)
        .map((token) => ({
            symbol: token.symbol,
            name: token.name,
            address: token.address,
            decimals: token.decimals,
            priceUsd: pickOraclePrice(token.symbol, prices.get(token.symbol)),
            change24h: null as number | null,
            sparkline: [] as number[],
            network: 'stellar' as const,
        }))
        .sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export async function marketDetail(symbol: string, range: string) {
    const upper = symbol.toUpperCase();
    const markets = await listMarkets();
    const market = markets.find((m) => m.symbol === upper);
    if (!market) throw new TradeError('That stock is not available.', 404);
    const current = mode();
    if (current === 'mock') {
        return { market, candles: mockCandles(upper, range === '1M' ? 30 : range === '1W' ? 42 : 24) };
    }
    const now = Math.floor(Date.now() / 1000);
    const interval = range === '1M' ? '1d' : '1h';
    const from = now - (range === '1M' ? 30 : range === '1W' ? 7 : 1) * 86400;
    const candles = await new SodaxClient().candles(upper, interval, from, now);
    return {
        market,
        candles: candles.map((c) => ({
            timestamp: c.timestamp,
            open: Number(c.open),
            high: Number(c.high),
            low: Number(c.low),
            close: Number(c.close),
        })),
    };
}

async function stockQuote(input: {
    side: Side;
    symbol: string;
    amount: string;
    currency: AmountCurrency;
    rate: string;
}): Promise<QuoteSnapshot> {
    const symbol = input.symbol.toUpperCase();
    if (symbol === 'USDC' || symbol === 'USDY') throw new TradeError('Stock trades are USDC against one stock.');
    const current = mode();
    const bps = partnerFeeBps();
    const slippage = DEFAULT_SLIPPAGE_BPS;

    if (current === 'mock') {
        const stock = findCatalogStock(symbol);
        if (!stock) throw new TradeError('That stock is not in the mock market.');
        const price = stock.priceUsd.toFixed(4);
        if (input.side === 'buy') {
            if (input.currency === 'TOKEN') throw new TradeError('Buy stocks with ZMW or USD.');
            const usdc = input.currency === 'USD' ? input.amount : divideHuman(input.amount, input.rate);
            if (compareHuman(usdc, '1') < 0) throw new TradeError('Minimum buy is 1 USDC.');
            const { fee, net } = feeOnUsdc(usdc, bps);
            const effective = multiplyHuman(price, SPREAD);
            const tokens = divideHuman(net, effective);
            const outputSmallest = toSmallestUnit(tokens);
            const minSmallest = applySlippageBps(outputSmallest, slippage);
            return snapshot({
                product: 'stock',
                side: 'buy',
                symbol,
                name: stock.name,
                payAmount: input.amount,
                paySymbol: input.currency === 'ZMW' ? 'ZMW' : 'USDC',
                payCurrency: input.currency,
                usdcAmount: usdc,
                receiveAmount: tokens,
                receiveSymbol: symbol,
                priceUsd: price,
                minReceive: fromSmallestUnit(minSmallest),
                slippageBps: slippage,
                partnerFeeBps: bps,
                partnerFeeUsdc: fee,
                route: 'mock',
                routeReason: 'Simulated quote. Live mode asks a SODAX solver to fill USDC to this stock on Stellar.',
                inputSmallest: toSmallestUnit(usdc),
                outputSmallest,
                minOutputSmallest: minSmallest,
                tokenAddress: stock.address,
                tokenDecimals: stock.decimals,
                usdcAddress: STELLAR_USDC_SAC,
            });
        }
        if (input.currency !== 'TOKEN') throw new TradeError('Sell a token amount.');
        if (compareHuman(input.amount, '0.0000001') < 0) throw new TradeError('Enter a token amount.');
        const gross = multiplyHuman(input.amount, multiplyHuman(price, SPREAD_OUT));
        const { fee, net } = feeOnUsdc(gross, bps);
        const outputSmallest = toSmallestUnit(net);
        const minSmallest = applySlippageBps(outputSmallest, slippage);
        return snapshot({
            product: 'stock',
            side: 'sell',
            symbol,
            name: stock.name,
            payAmount: input.amount,
            paySymbol: symbol,
            payCurrency: 'TOKEN',
            usdcAmount: net,
            receiveAmount: net,
            receiveSymbol: 'USDC',
            priceUsd: price,
            minReceive: fromSmallestUnit(minSmallest),
            slippageBps: slippage,
            partnerFeeBps: bps,
            partnerFeeUsdc: fee,
            route: 'mock',
            routeReason: 'Simulated quote. Live mode sells the stock back to USDC on Stellar.',
            inputSmallest: toSmallestUnit(input.amount),
            outputSmallest,
            minOutputSmallest: minSmallest,
            tokenAddress: stock.address,
            tokenDecimals: stock.decimals,
            usdcAddress: STELLAR_USDC_SAC,
        });
    }

    const tokens = await liveTokens();
    const stellar = tokens.filter((t) => t.chain === 'stellar');
    const stock = stellar.find((t) => t.isRwa && t.symbol === symbol);
    const usdc = stellar.find((t) => t.symbol === 'USDC' && !t.isRwa);
    if (!stock || !usdc) throw new TradeError('SODAX does not list that stock against USDC on Stellar right now.', 404);
    const priceNum = pickOraclePrice(symbol, (await oraclePriceMap()).get(symbol));
    const price = priceNum ? priceNum.toFixed(4) : '0';
    const client = new SodaxClient();
    if (input.side === 'buy') {
        if (input.currency === 'TOKEN') throw new TradeError('Buy stocks with ZMW or USD.');
        const usdcHuman = input.currency === 'USD' ? input.amount : divideHuman(input.amount, input.rate);
        if (compareHuman(usdcHuman, '1') < 0) throw new TradeError('Minimum buy is 1 USDC.');
        const quoted = await client.quote({
            tokenSrc: usdc.address,
            tokenDst: stock.address,
            amount: toSmallestUnit(usdcHuman, usdc.decimals),
        });
        const minSmallest = applySlippageBps(quoted.quotedAmount, slippage);
        const { fee } = feeOnUsdc(usdcHuman, bps);
        return snapshot({
            product: 'stock',
            side: 'buy',
            symbol,
            name: stock.name,
            payAmount: input.amount,
            paySymbol: input.currency === 'ZMW' ? 'ZMW' : 'USDC',
            payCurrency: input.currency,
            usdcAmount: usdcHuman,
            receiveAmount: fromSmallestUnit(quoted.quotedAmount, stock.decimals),
            receiveSymbol: symbol,
            priceUsd: price,
            minReceive: fromSmallestUnit(minSmallest, stock.decimals),
            slippageBps: slippage,
            partnerFeeBps: bps,
            partnerFeeUsdc: fee,
            route: 'sodax',
            routeReason: 'A solver on the SODAX marketplace fills this USDC to stock swap on Stellar.',
            inputSmallest: toSmallestUnit(usdcHuman, usdc.decimals),
            outputSmallest: quoted.quotedAmount,
            minOutputSmallest: minSmallest,
            tokenAddress: stock.address,
            tokenDecimals: stock.decimals,
            usdcAddress: usdc.address,
        });
    }
    if (input.currency !== 'TOKEN') throw new TradeError('Sell a token amount.');
    const quoted = await client.quote({
        tokenSrc: stock.address,
        tokenDst: usdc.address,
        amount: toSmallestUnit(input.amount, stock.decimals),
    });
    const minSmallest = applySlippageBps(quoted.quotedAmount, slippage);
    const receive = fromSmallestUnit(quoted.quotedAmount, usdc.decimals);
    const { fee } = feeOnUsdc(receive, bps);
    return snapshot({
        product: 'stock',
        side: 'sell',
        symbol,
        name: stock.name,
        payAmount: input.amount,
        paySymbol: symbol,
        payCurrency: 'TOKEN',
        usdcAmount: receive,
        receiveAmount: receive,
        receiveSymbol: 'USDC',
        priceUsd: price,
        minReceive: fromSmallestUnit(minSmallest, usdc.decimals),
        slippageBps: slippage,
        partnerFeeBps: bps,
        partnerFeeUsdc: fee,
        route: 'sodax',
        routeReason: 'A solver on the SODAX marketplace fills this stock to USDC swap on Stellar.',
        inputSmallest: toSmallestUnit(input.amount, stock.decimals),
        outputSmallest: quoted.quotedAmount,
        minOutputSmallest: minSmallest,
        tokenAddress: stock.address,
        tokenDecimals: stock.decimals,
        usdcAddress: usdc.address,
    });
}

async function savingsQuote(input: {
    side: Side;
    amount: string;
    currency: AmountCurrency;
    rate: string;
}): Promise<QuoteSnapshot> {
    const current = mode();
    const bps = partnerFeeBps();
    const slippage = DEFAULT_SLIPPAGE_BPS;
    const tokens = current === 'live' ? await liveTokens() : [{ chain: 'sui', symbol: 'USDY' }];
    const choice = chooseSavingsRoute(tokens.map((t) => ({ chain: t.chain, symbol: t.symbol })));

    if (current === 'mock' || choice.route === 'stellar_dex') {
        const price = current === 'mock' ? MOCK_USDY_USDC_PRICE : null;
        if (input.side === 'buy') {
            if (input.currency === 'TOKEN') throw new TradeError('Buy USDY with ZMW or USD.');
            const usdc = input.currency === 'USD' ? input.amount : divideHuman(input.amount, input.rate);
            if (compareHuman(usdc, '1') < 0) throw new TradeError('Minimum buy is 1 USDC.');
            let receive = '0';
            let minReceive = '0';
            let usedPrice = price ?? MOCK_USDY_USDC_PRICE;
            if (current === 'live') {
                const path = await strictSendQuote({ send: usdcAsset(), sendAmount: usdc, dest: usdyAsset() });
                receive = path.destinationAmount;
                minReceive = path.minDestination;
                usedPrice = divideHuman(usdc, receive);
            } else {
                const { net, fee } = feeOnUsdc(usdc, bps);
                receive = divideHuman(net, multiplyHuman(usedPrice, SPREAD));
                const minSmallest = applySlippageBps(toSmallestUnit(receive), slippage);
                minReceive = fromSmallestUnit(minSmallest);
                return snapshot({
                    product: 'savings',
                    side: 'buy',
                    symbol: 'USDY',
                    name: 'Ondo US Dollar Yield',
                    payAmount: input.amount,
                    paySymbol: input.currency === 'ZMW' ? 'ZMW' : 'USDC',
                    payCurrency: input.currency,
                    usdcAmount: usdc,
                    receiveAmount: receive,
                    receiveSymbol: 'USDY',
                    priceUsd: usedPrice,
                    minReceive,
                    slippageBps: slippage,
                    partnerFeeBps: bps,
                    partnerFeeUsdc: fee,
                    route: 'mock',
                    routeReason: `Simulated. ${choice.reason}`,
                    inputSmallest: toSmallestUnit(usdc),
                    outputSmallest: toSmallestUnit(receive),
                    minOutputSmallest: minSmallest,
                    tokenAddress: USDY_SAC,
                    tokenDecimals: 7,
                    usdcAddress: STELLAR_USDC_SAC,
                });
            }
            const minSmallest = toSmallestUnit(minReceive);
            return snapshot({
                product: 'savings',
                side: 'buy',
                symbol: 'USDY',
                name: 'Ondo US Dollar Yield',
                payAmount: input.amount,
                paySymbol: input.currency === 'ZMW' ? 'ZMW' : 'USDC',
                payCurrency: input.currency,
                usdcAmount: usdc,
                receiveAmount: receive,
                receiveSymbol: 'USDY',
                priceUsd: usedPrice,
                minReceive,
                slippageBps: slippage,
                partnerFeeBps: 0,
                partnerFeeUsdc: '0',
                route: 'stellar_dex',
                routeReason: choice.reason,
                inputSmallest: toSmallestUnit(usdc),
                outputSmallest: toSmallestUnit(receive),
                minOutputSmallest: minSmallest,
                tokenAddress: USDY_SAC,
                tokenDecimals: 7,
                usdcAddress: STELLAR_USDC_SAC,
            });
        }
        if (input.currency !== 'TOKEN') throw new TradeError('Sell a USDY amount.');
        if (current === 'live') {
            const path = await strictSendQuote({ send: usdyAsset(), sendAmount: input.amount, dest: usdcAsset() });
            return snapshot({
                product: 'savings',
                side: 'sell',
                symbol: 'USDY',
                name: 'Ondo US Dollar Yield',
                payAmount: input.amount,
                paySymbol: 'USDY',
                payCurrency: 'TOKEN',
                usdcAmount: path.destinationAmount,
                receiveAmount: path.destinationAmount,
                receiveSymbol: 'USDC',
                priceUsd: divideHuman(path.destinationAmount, input.amount),
                minReceive: path.minDestination,
                slippageBps: slippage,
                partnerFeeBps: 0,
                partnerFeeUsdc: '0',
                route: 'stellar_dex',
                routeReason: choice.reason,
                inputSmallest: toSmallestUnit(input.amount),
                outputSmallest: toSmallestUnit(path.destinationAmount),
                minOutputSmallest: toSmallestUnit(path.minDestination),
                tokenAddress: USDY_SAC,
                tokenDecimals: 7,
                usdcAddress: STELLAR_USDC_SAC,
            });
        }
        const gross = multiplyHuman(input.amount, multiplyHuman(MOCK_USDY_USDC_PRICE, SPREAD_OUT));
        const { fee, net } = feeOnUsdc(gross, bps);
        const minSmallest = applySlippageBps(toSmallestUnit(net), slippage);
        return snapshot({
            product: 'savings',
            side: 'sell',
            symbol: 'USDY',
            name: 'Ondo US Dollar Yield',
            payAmount: input.amount,
            paySymbol: 'USDY',
            payCurrency: 'TOKEN',
            usdcAmount: net,
            receiveAmount: net,
            receiveSymbol: 'USDC',
            priceUsd: MOCK_USDY_USDC_PRICE,
            minReceive: fromSmallestUnit(minSmallest),
            slippageBps: slippage,
            partnerFeeBps: bps,
            partnerFeeUsdc: fee,
            route: 'mock',
            routeReason: `Simulated. ${choice.reason}`,
            inputSmallest: toSmallestUnit(input.amount),
            outputSmallest: toSmallestUnit(net),
            minOutputSmallest: minSmallest,
            tokenAddress: USDY_SAC,
            tokenDecimals: 7,
            usdcAddress: STELLAR_USDC_SAC,
        });
    }

    throw new TradeError('SODAX USDY on Stellar is not wired yet. Savings uses the Stellar DEX.');
}

export async function createQuote(input: {
    product: Product;
    side: Side;
    symbol: string;
    amount: string;
    currency: AmountCurrency;
}): Promise<QuoteSnapshot> {
    if (!/^\d+(\.\d+)?$/.test(input.amount) || input.amount === '0') throw new TradeError('Enter an amount.');
    const rate = await zmwPerUsdc();
    try {
        if (input.product === 'savings') {
            return await savingsQuote({ side: input.side, amount: input.amount, currency: input.currency, rate });
        }
        return await stockQuote({ ...input, rate });
    } catch (err) {
        if (err instanceof DecimalError) throw new TradeError(err.message);
        throw err;
    }
}

function decisionFor(product: Product, country: string, notUsPerson: boolean): EligibilityDecision {
    return product === 'savings' ? savingsEligibility(country, notUsPerson) : stockEligibility(country, notUsPerson);
}

export async function getEligibility(userId: string, product: Product) {
    const { country } = await userWallet(userId);
    const rows = await sql`
        SELECT not_us_person, accepted_notice, blocked, block_reason, confirmed_at
        FROM product_eligibility
        WHERE user_id = ${userId} AND product = ${product}
        LIMIT 1
    `;
    const row = rows[0] as
        | { not_us_person: boolean; accepted_notice: boolean; blocked: boolean; block_reason: string | null; confirmed_at: string | null }
        | undefined;
    const countryDecision = decisionFor(product, country, true);
    const notice = product === 'savings' ? SAVINGS_ELIGIBILITY_NOTICE : STOCK_ELIGIBILITY_NOTICE;
    const issuerNotice = product === 'savings' ? SAVINGS_ISSUER_NOTICE : STOCK_ISSUER_NOTICE;
    if (!countryDecision.allowed || row?.blocked) {
        return {
            status: 'blocked' as const,
            country,
            reason: row?.block_reason || countryDecision.reason,
            notice,
            issuerNotice,
        };
    }
    if (row?.confirmed_at && row.not_us_person && row.accepted_notice) {
        return { status: 'ok' as const, country, reason: null, notice, issuerNotice };
    }
    return { status: 'required' as const, country, reason: null, notice, issuerNotice };
}

export async function acceptEligibility(
    userId: string,
    product: Product,
    body: { notUsPerson?: boolean; acceptedNotice?: boolean }
) {
    if (!body.notUsPerson || !body.acceptedNotice) {
        throw new TradeError('Confirm that you are not a US person and that you understand the notice.');
    }
    const { country } = await userWallet(userId);
    const decision = decisionFor(product, country, true);
    await sql`
        INSERT INTO product_eligibility (
            user_id, product, country_code, not_us_person, accepted_notice, blocked, block_reason, confirmed_at, updated_at
        ) VALUES (
            ${userId},
            ${product},
            ${country},
            ${true},
            ${true},
            ${!decision.allowed},
            ${decision.reason},
            ${decision.allowed ? new Date().toISOString() : null},
            NOW()
        )
        ON CONFLICT (user_id, product) DO UPDATE SET
            country_code = EXCLUDED.country_code,
            not_us_person = EXCLUDED.not_us_person,
            accepted_notice = EXCLUDED.accepted_notice,
            blocked = EXCLUDED.blocked,
            block_reason = EXCLUDED.block_reason,
            confirmed_at = EXCLUDED.confirmed_at,
            updated_at = NOW()
    `;
    if (!decision.allowed) throw new TradeError(decision.reason || 'Not eligible.', 403);
    return getEligibility(userId, product);
}

async function assertEligible(userId: string, product: Product) {
    const view = await getEligibility(userId, product);
    if (view.status === 'blocked') throw new TradeError(view.reason || 'Not eligible.', 403);
    if (view.status !== 'ok') throw new TradeError('Confirm eligibility before trading.', 403);
}

export async function createIntent(
    userId: string,
    input: { product: Product; side: Side; symbol: string; amount: string; currency: AmountCurrency }
) {
    await assertEligible(userId, input.product);
    const recent = await sql`
        SELECT COUNT(*)::int AS c FROM stock_orders
        WHERE user_id = ${userId} AND created_at >= NOW() - INTERVAL '1 hour'
    `;
    if (Number((recent[0] as { c: number }).c) >= 20) {
        throw new TradeError('Too many stock orders. Wait before trying again.');
    }
    const quote = await createQuote(input);
    const prep = await prepareOutboundRequest(userId);
    const code = generateConfirmCode();
    const salt = `${userId}:${Date.now()}`;
    const hash = `${salt}|${hashConfirmCode(code, salt)}`;
    const status = transition('quoted', { type: 'send_code' });
    const current = mode();
    const rows = await sql`
        INSERT INTO stock_orders (
            user_id, product, side, symbol, token_address, token_decimals,
            input_symbol, output_symbol, amount_input, amount_currency,
            input_smallest, quoted_output_smallest, min_output_smallest, output_human, price_usd,
            slippage_bps, partner_fee_bps, status, mode, route, quote_json,
            confirm_code_hash, confirm_expires_at, updated_at
        ) VALUES (
            ${userId},
            ${quote.product},
            ${quote.side},
            ${quote.symbol},
            ${quote.tokenAddress},
            ${quote.tokenDecimals},
            ${quote.paySymbol},
            ${quote.receiveSymbol},
            ${quote.payAmount},
            ${quote.payCurrency},
            ${quote.inputSmallest},
            ${quote.outputSmallest},
            ${quote.minOutputSmallest},
            ${quote.receiveAmount},
            ${quote.priceUsd},
            ${quote.slippageBps},
            ${quote.partnerFeeBps},
            ${status},
            ${current},
            ${quote.route},
            ${sql.json(quote as unknown as postgres.JSONValue)},
            ${hash},
            ${new Date(Date.now() + 10 * 60 * 1000).toISOString()},
            NOW()
        )
        RETURNING id
    `;
    const intentId = (rows[0] as { id: string }).id;
    const action = quote.product === 'savings' ? 'savings' : 'stock';
    const sent = await deliverConfirmCode(prep.email, code, action);
    return {
        intentId,
        summary: quote,
        codeDelivery: sent.delivery,
        maskedEmail: sent.maskedEmail,
        ...(sent.delivery === 'dev' ? { devConfirmCode: code } : {}),
    };
}

async function loadOrder(userId: string, id: string): Promise<OrderRow> {
    const rows = await sql`
        SELECT * FROM stock_orders WHERE id = ${id} AND user_id = ${userId} LIMIT 1
    `;
    const row = rows[0] as OrderRow | undefined;
    if (!row) throw new TradeError('Order not found.', 404);
    return row;
}

function codeMatches(row: OrderRow, confirmCode: string): boolean {
    const [salt, expected] = (row.confirm_code_hash ?? '').split('|');
    if (!salt || !expected) return false;
    return hashConfirmCode(confirmCode.replace(/\D/g, ''), salt) === expected;
}

async function failCode(row: OrderRow): Promise<never> {
    const attempts = Number(row.confirm_attempts) + 1;
    const status = attempts >= 5 ? 'cancelled' : row.status;
    await sql`
        UPDATE stock_orders
        SET confirm_attempts = ${attempts}, status = ${status}, updated_at = NOW()
        WHERE id = ${row.id}
    `;
    if (attempts >= 5) throw new TradeError('Too many incorrect codes. Start again.');
    throw new TradeError('Incorrect confirmation code.');
}

function swapBody(quote: QuoteSnapshot, publicKey: string, deadline: string): SwapBody {
    const buying = quote.side === 'buy';
    return {
        srcChainKey: 'stellar',
        dstChainKey: 'stellar',
        inputToken: buying ? quote.usdcAddress : quote.tokenAddress,
        outputToken: buying ? quote.tokenAddress : quote.usdcAddress,
        inputAmount: quote.inputSmallest,
        minOutputAmount: quote.minOutputSmallest,
        deadline,
        allowPartialFill: false,
        srcAddress: publicKey,
        dstAddress: publicKey,
    };
}

async function nextLivePlan(row: OrderRow, publicKey: string): Promise<{ xdr: string; step: 'trustline' | 'swap'; intent?: Record<string, unknown>; relayData?: string }> {
    const quote = asQuote(row.quote_json);
    if (quote.route === 'stellar_dex') {
        const balances = await loadClassicBalances(publicKey);
        const needsUsdy = quote.side === 'buy' && !hasTrustline(balances, USDY_CODE, USDY_ISSUER);
        const needsUsdc = quote.side === 'sell' && !hasTrustline(balances, 'USDC', usdcAsset().issuer);
        if ((needsUsdy || needsUsdc) && row.status !== 'pending_signature') {
            const asset = needsUsdy ? usdyAsset() : usdcAsset();
            return { xdr: await buildTrustlineXdr(publicKey, asset), step: 'trustline' };
        }
        const send = quote.side === 'buy' ? usdcAsset() : usdyAsset();
        const dest = quote.side === 'buy' ? usdyAsset() : usdcAsset();
        const sendAmount = quote.side === 'buy' ? quote.usdcAmount : quote.payAmount;
        return {
            xdr: await buildPathPaymentXdr({
                publicKey,
                send,
                sendAmount,
                dest,
                destMin: quote.minReceive,
            }),
            step: 'swap',
        };
    }
    const client = new SodaxClient();
    const deadline = await client.deadline();
    const body = swapBody(quote, publicKey, deadline);
    if (row.status !== 'pending_signature') {
        const valid = await client.allowanceValid(body);
        if (!valid) {
            const approve = await client.buildApprove(body);
            return { xdr: approve.xdr, step: 'trustline' };
        }
    }
    const intent = await client.buildIntent(body);
    return { xdr: intent.xdr, step: 'swap', intent: intent.intent, relayData: intent.relayData };
}

export async function confirmOrder(userId: string, intentId: string, confirmCode: string) {
    const row = await loadOrder(userId, intentId);
    if (row.status === 'solved' || row.status === 'submitted') {
        return { success: true, order: publicOrder(row) };
    }
    if (!codeMatches(row, confirmCode)) return failCode(row);
    if (row.confirm_expires_at && new Date(row.confirm_expires_at).getTime() < Date.now() && row.status === 'pending_confirm') {
        await sql`UPDATE stock_orders SET status = 'expired', updated_at = NOW() WHERE id = ${row.id}`;
        throw new TradeError('Confirmation code expired. Start again.');
    }
    const hosted = await hasServerStoredSecret(userId);
    const { publicKey } = await userWallet(userId);
    let status: OrderStatus = row.status;
    if (status === 'pending_confirm') {
        status = transition(status, { type: 'code_verified', needsTrustline: false });
    }
    if (row.mode === 'mock' || row.route === 'mock') {
        await sql`
            UPDATE stock_orders SET status = ${status}, updated_at = NOW() WHERE id = ${row.id}
        `;
        if (hosted) {
            await sql`UPDATE stock_orders SET status = 'solved', tx_hash = ${'mock-' + row.id}, updated_at = NOW() WHERE id = ${row.id}`;
            return { success: true, order: publicOrder(await loadOrder(userId, row.id)) };
        }
        return {
            success: true,
            requiresClientSign: true,
            intentId: row.id,
            plan: { action: 'mock' as const, reference: row.id },
        };
    }

    const plan = await nextLivePlan(row, publicKey);
    const nextStatus = plan.step === 'trustline' ? 'trustline_required' : 'pending_signature';
    await sql`
        UPDATE stock_orders
        SET status = ${nextStatus},
            unsigned_xdr = ${plan.xdr},
            intent_json = ${sql.json({ step: plan.step, intent: plan.intent ?? null, relayData: plan.relayData ?? null } as unknown as postgres.JSONValue)},
            updated_at = NOW()
        WHERE id = ${row.id}
    `;
    if (!hosted) {
        return {
            success: true,
            requiresClientSign: true,
            intentId: row.id,
            step: plan.step,
            plan: { action: 'xdr' as const, xdr: plan.xdr },
        };
    }
    const secret = await getUserWalletSecret(userId);
    const txHash = await signAndSubmitXdr(plan.xdr, secret);
    await auditSign({ userId, reason: row.product === 'savings' ? 'savings' : 'stock', txHash });
    if (plan.step === 'trustline') {
        const again = await nextLivePlan({ ...(await loadOrder(userId, row.id)), status: 'pending_signature' }, publicKey);
        const swapHash = await signAndSubmitXdr(again.xdr, secret);
        await finishSigned(userId, row.id, swapHash, again);
        return { success: true, order: publicOrder(await loadOrder(userId, row.id)) };
    }
    await finishSigned(userId, row.id, txHash, plan);
    return { success: true, order: publicOrder(await loadOrder(userId, row.id)) };
}

async function finishSigned(
    userId: string,
    orderId: string,
    txHash: string,
    plan: { step: string; intent?: Record<string, unknown>; relayData?: string }
) {
    const row = await loadOrder(userId, orderId);
    if (row.route === 'stellar_dex' || row.route === 'mock') {
        const status = transition(row.status === 'trustline_required' ? 'pending_signature' : row.status, { type: 'dex_filled' });
        await sql`
            UPDATE stock_orders SET status = ${status}, tx_hash = ${txHash}, updated_at = NOW() WHERE id = ${orderId}
        `;
        return;
    }
    if (!plan.intent || !plan.relayData) throw new TradeError('Missing SODAX intent. Start the trade again.');
    const { publicKey } = await userWallet(userId);
    await new SodaxClient().submitTx({
        txHash,
        srcChainKey: 'stellar',
        walletAddress: publicKey,
        intent: plan.intent,
        relayData: plan.relayData,
    });
    const status = transition(row.status === 'pending_signature' ? row.status : 'pending_signature', { type: 'intent_signed' });
    await sql`
        UPDATE stock_orders SET status = ${status}, tx_hash = ${txHash}, updated_at = NOW() WHERE id = ${orderId}
    `;
}

export async function finalizeOrder(userId: string, intentId: string, txHash: string) {
    const row = await loadOrder(userId, intentId);
    if (!txHash) throw new TradeError('Missing transaction hash.');
    if (row.mode === 'mock' || row.route === 'mock') {
        if (txHash !== `mock-${row.id}`) throw new TradeError('Wallet signature did not match this order.');
        const solved = transition('pending_signature', { type: 'dex_filled' });
        await sql`UPDATE stock_orders SET status = ${solved}, tx_hash = ${txHash}, updated_at = NOW() WHERE id = ${row.id}`;
        return { success: true, order: publicOrder(await loadOrder(userId, row.id)) };
    }
    if (row.status === 'trustline_required') {
        await sql`
            UPDATE stock_orders
            SET status = 'pending_signature',
                intent_json = ${sql.json({ ...(row.intent_json ?? {}), trustlineTx: txHash } as unknown as postgres.JSONValue)},
                updated_at = NOW()
            WHERE id = ${row.id}
        `;
        const { publicKey } = await userWallet(userId);
        const plan = await nextLivePlan(await loadOrder(userId, row.id), publicKey);
        await sql`
            UPDATE stock_orders
            SET unsigned_xdr = ${plan.xdr},
                intent_json = ${sql.json({ step: plan.step, intent: plan.intent ?? null, relayData: plan.relayData ?? null, trustlineTx: txHash } as unknown as postgres.JSONValue)},
                updated_at = NOW()
            WHERE id = ${row.id}
        `;
        return {
            success: true,
            requiresClientSign: true,
            intentId: row.id,
            step: plan.step,
            plan: { action: 'xdr' as const, xdr: plan.xdr },
        };
    }
    const intent = row.intent_json ?? {};
    await finishSigned(userId, row.id, txHash, {
        step: 'swap',
        intent: (intent.intent as Record<string, unknown> | undefined) ?? undefined,
        relayData: typeof intent.relayData === 'string' ? intent.relayData : undefined,
    });
    return { success: true, order: await refreshOrder(userId, row.id) };
}

export async function refreshOrder(userId: string, id: string) {
    const row = await loadOrder(userId, id);
    if (row.mode === 'mock' && !isTerminal(row.status) && row.status !== 'pending_confirm' && row.status !== 'pending_signature') {
        const next = advanceMockPipeline(row.status);
        if (next !== row.status) {
            await sql`UPDATE stock_orders SET status = ${next}, updated_at = NOW() WHERE id = ${row.id}`;
        }
    } else if (row.mode === 'live' && row.route === 'sodax' && row.tx_hash && !isTerminal(row.status)) {
        try {
            const remote = await new SodaxClient().submitStatus(row.tx_hash, 'stellar');
            const next = transition(row.status, { type: 'pipeline', status: remote.abandoned ? 'failed' : remote.status });
            await sql`
                UPDATE stock_orders
                SET status = ${next},
                    error_message = ${remote.userMessage},
                    updated_at = NOW()
                WHERE id = ${row.id}
            `;
        } catch (err) {
            if (!(err instanceof SodaxApiError)) throw err;
        }
    }
    return publicOrder(await loadOrder(userId, id));
}

export async function listOrders(userId: string, product?: Product) {
    const rows = product
        ? await sql`
            SELECT * FROM stock_orders
            WHERE user_id = ${userId} AND product = ${product}
            ORDER BY created_at DESC
            LIMIT 50
          `
        : await sql`
            SELECT * FROM stock_orders
            WHERE user_id = ${userId}
            ORDER BY created_at DESC
            LIMIT 50
          `;
    return (rows as unknown as OrderRow[]).map(publicOrder);
}

type Position = { amount: string; cost: string };

function addPosition(map: Map<string, Position>, symbol: string, amount: string, cost: string, sign: 1 | -1) {
    const current = map.get(symbol) ?? { amount: '0', cost: '0' };
    const amountSmall = BigInt(toSmallestUnit(current.amount)) + BigInt(sign) * BigInt(toSmallestUnit(amount));
    const costSmall = BigInt(toSmallestUnit(current.cost)) + BigInt(sign) * BigInt(toSmallestUnit(cost));
    map.set(symbol, {
        amount: fromSmallestUnit(amountSmall < BigInt(0) ? '0' : amountSmall.toString()),
        cost: fromSmallestUnit(costSmall < BigInt(0) ? '0' : costSmall.toString()),
    });
}

export async function portfolio(userId: string) {
    const rate = await zmwPerUsdc();
    const { publicKey } = await userWallet(userId);
    const rows = (await sql`
        SELECT * FROM stock_orders WHERE user_id = ${userId} AND status = 'solved'
    `) as unknown as OrderRow[];
    const stocks = new Map<string, Position>();
    const savings: Position = { amount: '0', cost: '0' };
    for (const row of rows) {
        const quote = row.quote_json;
        if (!quote) continue;
        if (row.product === 'stock') {
            if (row.side === 'buy') addPosition(stocks, row.symbol, quote.receiveAmount, quote.usdcAmount, 1);
            else addPosition(stocks, row.symbol, quote.payAmount, quote.receiveAmount, -1);
        } else if (row.side === 'buy') {
            savings.amount = fromSmallestUnit(
                (BigInt(toSmallestUnit(savings.amount)) + BigInt(toSmallestUnit(quote.receiveAmount))).toString()
            );
            savings.cost = fromSmallestUnit(
                (BigInt(toSmallestUnit(savings.cost)) + BigInt(toSmallestUnit(quote.usdcAmount))).toString()
            );
        } else {
            const nextAmount = BigInt(toSmallestUnit(savings.amount)) - BigInt(toSmallestUnit(quote.payAmount));
            const nextCost = BigInt(toSmallestUnit(savings.cost)) - BigInt(toSmallestUnit(quote.receiveAmount));
            savings.amount = fromSmallestUnit((nextAmount > BigInt(0) ? nextAmount : BigInt(0)).toString());
            savings.cost = fromSmallestUnit((nextCost > BigInt(0) ? nextCost : BigInt(0)).toString());
        }
    }

    const current = stocksMode();
    const markets = current === 'mock' ? await listMarkets() : await listMarkets().catch(() => []);
    const priceBySymbol = new Map(markets.map((m) => [m.symbol, m.priceUsd]));
    if (current === 'live') {
        const balances = await loadClassicBalances(publicKey);
        for (const market of markets) {
            const classic = classicBalance(balances, market.symbol, '');
            if (classic !== '0' && compareHuman(classic, '0') > 0) {
                const existing = stocks.get(market.symbol) ?? { amount: '0', cost: '0' };
                if (compareHuman(classic, existing.amount) > 0) {
                    stocks.set(market.symbol, { amount: classic, cost: existing.cost });
                }
            }
        }
        for (const [symbol, position] of stocks) {
            const market = markets.find((m) => m.symbol === symbol);
            if (!market?.address) continue;
            const onChain = await readSacBalance(market.address, publicKey);
            if (onChain && compareHuman(onChain, '0') > 0) {
                stocks.set(symbol, { ...position, amount: onChain });
            }
        }
    }

    const holdings = [...stocks.entries()]
        .filter(([, position]) => compareHuman(position.amount, '0') > 0)
        .map(([symbol, position]) => {
            const market = markets.find((m) => m.symbol === symbol);
            const price = market?.priceUsd ? String(market.priceUsd) : priceBySymbol.get(symbol) ? String(priceBySymbol.get(symbol)) : '0';
            const valueUsd = price === '0' ? '0' : multiplyHuman(position.amount, price.includes('.') ? price : Number(price).toFixed(4));
            return {
                symbol,
                name: market?.name ?? symbol,
                amount: position.amount,
                priceUsd: price,
                valueUsd,
                valueZmw: multiplyHuman(valueUsd, rate),
                costUsd: position.cost,
            };
        });
    const total = holdings.reduce((sum, h) => fromSmallestUnit((BigInt(toSmallestUnit(sum)) + BigInt(toSmallestUnit(h.valueUsd))).toString()), '0');
    return {
        mode: current,
        currency: 'ZMW',
        zmwPerUsdc: rate,
        totalUsd: total,
        totalZmw: multiplyHuman(total, rate),
        holdings: holdings.map((h) => ({
            ...h,
            allocation: total === '0' ? 0 : Number(divideHuman(h.valueUsd, total)) * 100,
        })),
        notices: { issuer: STOCK_ISSUER_NOTICE },
    };
}

export async function savingsPosition(userId: string) {
    const book = await portfolio(userId);
    const { publicKey } = await userWallet(userId);
    const rows = (await sql`
        SELECT * FROM stock_orders WHERE user_id = ${userId} AND product = 'savings' AND status = 'solved'
    `) as unknown as OrderRow[];
    let amount = '0';
    let cost = '0';
    for (const row of rows) {
        const quote = row.quote_json;
        if (!quote) continue;
        if (row.side === 'buy') {
            amount = fromSmallestUnit((BigInt(toSmallestUnit(amount)) + BigInt(toSmallestUnit(quote.receiveAmount))).toString());
            cost = fromSmallestUnit((BigInt(toSmallestUnit(cost)) + BigInt(toSmallestUnit(quote.usdcAmount))).toString());
        } else {
            const nextAmount = BigInt(toSmallestUnit(amount)) - BigInt(toSmallestUnit(quote.payAmount));
            const nextCost = BigInt(toSmallestUnit(cost)) - BigInt(toSmallestUnit(quote.receiveAmount));
            amount = fromSmallestUnit((nextAmount > BigInt(0) ? nextAmount : BigInt(0)).toString());
            cost = fromSmallestUnit((nextCost > BigInt(0) ? nextCost : BigInt(0)).toString());
        }
    }
    const current = stocksMode();
    let onChain = amount;
    let usdc = '0';
    let price = current === 'mock' ? MOCK_USDY_USDC_PRICE : '';
    if (current === 'live') {
        const balances = await loadClassicBalances(publicKey);
        onChain = classicBalance(balances, USDY_CODE, USDY_ISSUER);
        usdc = classicBalance(balances, 'USDC', usdcAsset().getIssuer());
        try {
            const path = await strictSendQuote({ send: usdcAsset(), sendAmount: '10', dest: usdyAsset() });
            price = divideHuman('10', path.destinationAmount);
        } catch {
            price = '';
        }
    }
    const balance = current === 'live' && compareHuman(onChain, '0') > 0 ? onChain : amount;
    const valueUsd = price ? multiplyHuman(balance, price) : null;
    const accruedUsd = valueUsd ? subtractHuman(valueUsd, cost) : null;
    const apy = await getUsdyApy();
    const route = chooseSavingsRoute(
        current === 'live'
            ? (await liveTokens().catch(() => [{ chain: 'sui', symbol: 'USDY', name: '', address: '', decimals: 6, isRwa: false }])).map((t) => ({
                  chain: t.chain,
                  symbol: t.symbol,
              }))
            : [{ chain: 'sui', symbol: 'USDY' }]
    );
    return {
        mode: current,
        code: USDY_CODE,
        issuer: USDY_ISSUER,
        sac: USDY_SAC,
        balance,
        usdcBalance: usdc,
        priceUsd: price || null,
        valueUsd,
        costUsd: cost,
        accruedUsd,
        apy,
        route: route.route,
        routeReason: route.reason,
        zmwPerUsdc: book.zmwPerUsdc,
        valueZmw: valueUsd ? multiplyHuman(valueUsd, book.zmwPerUsdc) : null,
        notices: { issuer: SAVINGS_ISSUER_NOTICE, eligibility: SAVINGS_ELIGIBILITY_NOTICE },
    };
}

export function tradeErrorStatus(err: unknown): { message: string; status: number } {
    if (err instanceof TradeError) return { message: err.message, status: err.status };
    if (err instanceof SodaxApiError) return { message: err.message, status: err.status >= 400 && err.status < 600 ? err.status : 502 };
    if (err instanceof DecimalError) return { message: err.message, status: 400 };
    if (err instanceof Error && err.name === 'StocksConfigError') return { message: err.message, status: 409 };
    return { message: 'Something went wrong with this stock order.', status: 500 };
}
