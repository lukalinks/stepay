import { SODAX_API_BASE, sodaxPartnerFee, type StocksMode } from './config';

export type SodaxFetch = (url: string, init?: RequestInit) => Promise<Response>;

export type SodaxToken = {
    chain: string;
    symbol: string;
    name: string;
    address: string;
    decimals: number;
    isRwa: boolean;
};

export class SodaxApiError extends Error {
    status: number;
    constructor(message: string, status = 502) {
        super(message);
        this.name = 'SodaxApiError';
        this.status = status;
    }
}

export type QuoteRequest = {
    tokenSrc: string;
    tokenDst: string;
    amount: string;
    tokenSrcChainKey?: string;
    tokenDstChainKey?: string;
    quoteType?: 'exact_input';
};

export type SwapBody = {
    srcChainKey: string;
    dstChainKey: string;
    inputToken: string;
    outputToken: string;
    inputAmount: string;
    minOutputAmount: string;
    deadline: string;
    allowPartialFill: boolean;
    srcAddress: string;
    dstAddress: string;
    solver?: string;
    data?: string;
};

function unwrap(payload: unknown): Record<string, unknown> {
    if (!payload || typeof payload !== 'object') return {};
    const record = payload as Record<string, unknown>;
    if (record.data && typeof record.data === 'object' && !Array.isArray(record.data)) {
        return record.data as Record<string, unknown>;
    }
    return record;
}

export function extractXdr(payload: unknown): string | null {
    if (typeof payload === 'string') {
        return payload.startsWith('AAAA') ? payload : null;
    }
    if (!payload || typeof payload !== 'object') return null;
    const record = payload as Record<string, unknown>;
    if (typeof record.xdr === 'string' && record.xdr.startsWith('AAAA')) return record.xdr;
    if (typeof record.data === 'string' && record.data.startsWith('AAAA')) return record.data;
    if (record.tx) return extractXdr(record.tx);
    return null;
}

export function extractRelayPayload(payload: unknown): string {
    if (!payload || typeof payload !== 'object') return typeof payload === 'string' ? payload : '';
    const record = payload as Record<string, unknown>;
    if (typeof record.relayData === 'string') return record.relayData;
    if (record.relayData && typeof record.relayData === 'object') {
        const relay = record.relayData as Record<string, unknown>;
        if (typeof relay.payload === 'string') return relay.payload;
    }
    return '';
}

export class SodaxClient {
    constructor(
        private readonly options: {
            apiKey?: string;
            baseUrl?: string;
            fetchImpl?: SodaxFetch;
            env?: NodeJS.ProcessEnv;
        } = {}
    ) {}

    private fetchImpl(): SodaxFetch {
        return this.options.fetchImpl ?? fetch;
    }

    private headers(json: boolean): Headers {
        const headers = new Headers();
        if (json) headers.set('content-type', 'application/json');
        const key = (this.options.apiKey ?? this.options.env?.SODAX_API_KEY ?? process.env.SODAX_API_KEY ?? '').trim();
        if (key) headers.set('x-api-key', key);
        return headers;
    }

    private async request(path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<unknown> {
        const base = (this.options.baseUrl ?? SODAX_API_BASE).replace(/\/$/, '');
        const response = await this.fetchImpl()(`${base}${path}`, {
            method: init.method,
            headers: this.headers(init.method === 'POST'),
            body: init.body === undefined ? undefined : JSON.stringify(init.body),
        });
        const text = await response.text();
        let payload: unknown = {};
        if (text) {
            try {
                payload = JSON.parse(text) as unknown;
            } catch {
                throw new SodaxApiError('SODAX returned a response that was not JSON.', response.status);
            }
        }
        if (!response.ok) {
            const record = payload as Record<string, unknown>;
            const message = typeof record.message === 'string' ? record.message : `SODAX request failed (${response.status}).`;
            throw new SodaxApiError(message, response.status);
        }
        return payload;
    }

    async listTokens(): Promise<SodaxToken[]> {
        const payload = (await this.request('/v1/swaps/tokens', { method: 'GET' })) as Record<string, unknown>;
        const groups = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
        const tokens: SodaxToken[] = [];
        for (const [chain, value] of Object.entries(groups)) {
            if (!Array.isArray(value)) continue;
            for (const item of value) {
                if (!item || typeof item !== 'object') continue;
                const token = item as Record<string, unknown>;
                if (typeof token.symbol !== 'string' || typeof token.address !== 'string') continue;
                tokens.push({
                    chain,
                    symbol: token.symbol.toUpperCase(),
                    name: typeof token.name === 'string' ? token.name : token.symbol,
                    address: token.address,
                    decimals: typeof token.decimals === 'number' ? token.decimals : 7,
                    isRwa: token.isRwa === true,
                });
            }
        }
        return tokens;
    }

    async listStellarStocks(): Promise<{ stocks: SodaxToken[]; usdc: SodaxToken | null }> {
        const tokens = await this.listTokens();
        const stellar = tokens.filter((t) => t.chain === 'stellar');
        return {
            stocks: stellar.filter((t) => t.isRwa),
            usdc: stellar.find((t) => t.symbol === 'USDC' && !t.isRwa) ?? null,
        };
    }

    async quote(request: QuoteRequest): Promise<{ quotedAmount: string }> {
        const fee = sodaxPartnerFee(this.options.env);
        const body: Record<string, unknown> = {
            tokenSrc: request.tokenSrc,
            tokenSrcChainKey: request.tokenSrcChainKey ?? 'stellar',
            tokenDst: request.tokenDst,
            tokenDstChainKey: request.tokenDstChainKey ?? 'stellar',
            amount: request.amount,
            quoteType: request.quoteType ?? 'exact_input',
        };
        if (fee) body.partnerFee = fee;
        const payload = unwrap(await this.request('/v1/swaps/quote', { method: 'POST', body }));
        const quoted = payload.quotedAmount ?? payload.quoted_amount;
        if (typeof quoted !== 'string' || !/^\d+$/.test(quoted)) {
            throw new SodaxApiError('SODAX quote did not include an amount.');
        }
        return { quotedAmount: quoted };
    }

    async deadline(): Promise<string> {
        const payload = unwrap(await this.request('/v1/swaps/deadline', { method: 'GET' }));
        const deadline = payload.deadline;
        if (typeof deadline === 'number') return String(deadline);
        if (typeof deadline === 'string' && /^\d+$/.test(deadline)) return deadline;
        throw new SodaxApiError('SODAX did not return a deadline.');
    }

    async allowanceValid(body: SwapBody): Promise<boolean> {
        const payload = unwrap(await this.request('/v1/swaps/allowance/check', { method: 'POST', body: this.swapBody(body) }));
        if (payload.valid === false || payload.sufficient === false || payload.needsTrustline === true) return false;
        if (payload.valid === true || payload.sufficient === true) return true;
        return false;
    }

    async buildApprove(body: SwapBody): Promise<{ xdr: string }> {
        const payload = await this.request('/v1/swaps/approve', { method: 'POST', body: this.swapBody(body) });
        const xdr = extractXdr(payload);
        if (!xdr) throw new SodaxApiError('SODAX did not return a trustline transaction.');
        return { xdr };
    }

    async buildIntent(body: SwapBody): Promise<{ xdr: string; intent: Record<string, unknown>; relayData: string }> {
        const payload = (await this.request('/v1/swaps/intents', { method: 'POST', body: this.swapBody(body) })) as Record<
            string,
            unknown
        >;
        const xdr = extractXdr(payload);
        const intent = payload.intent;
        const relayData = extractRelayPayload(payload);
        if (!xdr || !intent || typeof intent !== 'object' || !relayData) {
            throw new SodaxApiError('SODAX did not return a signable intent.');
        }
        return { xdr, intent: intent as Record<string, unknown>, relayData };
    }

    async submitTx(body: {
        txHash: string;
        srcChainKey: string;
        walletAddress: string;
        intent: Record<string, unknown>;
        relayData: string;
    }): Promise<{ status: string }> {
        const payload = unwrap(await this.request('/v1/swaps/submit-tx', { method: 'POST', body }));
        const status = typeof payload.status === 'string' ? payload.status : 'inserted';
        return { status };
    }

    async submitStatus(txHash: string, srcChainKey = 'stellar'): Promise<{
        status: string;
        userMessage: string | null;
        abandoned: boolean;
    }> {
        const query = new URLSearchParams({ txHash, srcChainKey });
        const payload = unwrap(
            await this.request(`/v1/swaps/submit-tx/status?${query.toString()}`, { method: 'GET' })
        );
        return {
            status: typeof payload.status === 'string' ? payload.status : 'pending',
            userMessage: typeof payload.userMessage === 'string' ? payload.userMessage : null,
            abandoned: Boolean(payload.abandonedAt),
        };
    }

    async candles(symbol: string, interval: string, from: number, to: number): Promise<
        { timestamp: number; open: string; high: string; low: string; close: string }[]
    > {
        const query = new URLSearchParams({
            symbol,
            interval,
            from: String(from),
            to: String(to),
        });
        const payload = unwrap(await this.request(`/v1/be/oracle/candles?${query.toString()}`, { method: 'GET' }));
        const candles = Array.isArray(payload.candles) ? payload.candles : [];
        return candles
            .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === 'object')
            .map((c) => ({
                timestamp: Number(c.timestamp),
                open: String(c.open ?? '0'),
                high: String(c.high ?? '0'),
                low: String(c.low ?? '0'),
                close: String(c.close ?? '0'),
            }))
            .filter((c) => Number.isFinite(c.timestamp));
    }

    private swapBody(body: SwapBody): Record<string, unknown> {
        const fee = sodaxPartnerFee(this.options.env);
        return {
            ...body,
            solver: body.solver ?? '0x0000000000000000000000000000000000000000',
            data: body.data ?? '0x',
            ...(fee ? { partnerFee: fee } : {}),
        };
    }
}

export function clientForMode(mode: StocksMode, fetchImpl?: SodaxFetch): SodaxClient | null {
    if (mode !== 'live') return null;
    return new SodaxClient({ fetchImpl });
}
