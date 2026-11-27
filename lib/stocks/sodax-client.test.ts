import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractXdr, SodaxClient } from './sodax-client.ts';

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
    });
}

describe('SODAX client', () => {
    it('keeps stellar RWA tokens and reads the USDC contract', async () => {
        const seen: string[] = [];
        const client = new SodaxClient({
            apiKey: 'server-key',
            fetchImpl: async (url, init) => {
                seen.push(String(url));
                assert.equal(new Headers(init?.headers).get('x-api-key'), 'server-key');
                return jsonResponse({
                    stellar: [
                        { symbol: 'USDC', name: 'USD Coin', address: 'CUSDC', decimals: 7 },
                        { symbol: 'NVDA', name: 'NVIDIA', address: 'CNVDA', decimals: 7, isRwa: true },
                        { symbol: 'XLM', name: 'Lumens', address: 'CX', decimals: 7, isRwa: false },
                    ],
                    sui: [{ symbol: 'USDY', name: 'Ondo US Dollar Yield', address: '0xusdy', decimals: 6 }],
                });
            },
        });
        const { stocks, usdc } = await client.listStellarStocks();
        assert.deepEqual(stocks.map((s) => s.symbol), ['NVDA']);
        assert.equal(usdc?.address, 'CUSDC');
        assert.equal(seen.length, 1);
    });

    it('quotes with a smallest-unit amount and omits a partner fee when unset', async () => {
        let body: Record<string, unknown> = {};
        const client = new SodaxClient({
            env: {},
            fetchImpl: async (_url, init) => {
                body = JSON.parse(String(init?.body));
                return jsonResponse({ quotedAmount: '644768' });
            },
        });
        const quote = await client.quote({
            tokenSrc: 'CUSDC',
            tokenDst: 'CNVDA',
            amount: '100000000',
        });
        assert.equal(quote.quotedAmount, '644768');
        assert.equal(body.amount, '100000000');
        assert.equal(body.quoteType, 'exact_input');
        assert.equal(body.tokenSrcChainKey, 'stellar');
        assert.equal('partnerFee' in body, false);
    });

    it('sends the partner fee and extracts Stellar approve XDR', async () => {
        const calls: { url: string; body?: Record<string, unknown> }[] = [];
        const client = new SodaxClient({
            env: { SODAX_PARTNER_FEE_BPS: '25', SODAX_PARTNER_ADDRESS: '0xabc' },
            fetchImpl: async (url, init) => {
                calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
                if (String(url).includes('/approve')) {
                    return jsonResponse({ tx: { data: 'AAAAAPPROVE' } });
                }
                if (String(url).includes('/allowance')) return jsonResponse({ valid: false });
                if (String(url).includes('/status')) return jsonResponse({ data: { status: 'solved', userMessage: null } });
                return jsonResponse({ quotedAmount: '1' });
            },
        });
        const valid = await client.allowanceValid({
            srcChainKey: 'stellar',
            dstChainKey: 'stellar',
            inputToken: 'A',
            outputToken: 'B',
            inputAmount: '1',
            minOutputAmount: '1',
            deadline: '10',
            allowPartialFill: false,
            srcAddress: 'G',
            dstAddress: 'G',
        });
        assert.equal(valid, false);
        const approve = await client.buildApprove({
            srcChainKey: 'stellar',
            dstChainKey: 'stellar',
            inputToken: 'A',
            outputToken: 'B',
            inputAmount: '1',
            minOutputAmount: '1',
            deadline: '10',
            allowPartialFill: false,
            srcAddress: 'G',
            dstAddress: 'G',
        });
        assert.equal(approve.xdr, 'AAAAAPPROVE');
        assert.equal(extractXdr({ tx: { xdr: 'AAAAX' } }), 'AAAAX');
        assert.deepEqual(calls[0].body?.partnerFee, { address: '0xabc', percentage: 25 });
        const status = await client.submitStatus('abc', 'stellar');
        assert.equal(status.status, 'solved');
        assert.match(calls.at(-1)?.url ?? '', /txHash=abc/);
    });

    it('rejects a partner fee above 100 bps before calling the network', async () => {
        const client = new SodaxClient({
            env: { SODAX_PARTNER_FEE_BPS: '250', SODAX_PARTNER_ADDRESS: '0xabc' },
            fetchImpl: async () => {
                throw new Error('should not fetch');
            },
        });
        await assert.rejects(() => client.quote({ tokenSrc: 'A', tokenDst: 'B', amount: '1' }), /100 bps/);
    });
});
