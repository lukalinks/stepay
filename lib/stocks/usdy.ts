/**
 * Ondo USDY on Stellar.
 * Asset code and issuer were read from https://ondo.finance/.well-known/stellar.toml
 * and match https://docs.ondo.finance/addresses (USDY and the Stellar asset contract).
 *
 * SODAX lists USDY on Sui, not in the Stellar token group. Horizon strict-send
 * returns a direct USDC → USDY path (empty path). Savings therefore uses a
 * Stellar DEX path payment, not SODAX and not Soroswap.
 */

export const USDY_CODE = 'USDY';
export const USDY_ISSUER = 'GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6';
export const USDY_SAC = 'CB3YA656OYIHU57657I5KGSBRHE5I3OZU4VFC22PYAOANFZHEWNYGAGP';
export const USDY_TOML_URL = 'https://ondo.finance/.well-known/stellar.toml';
export const USDY_PRODUCT_URL = 'https://ondo.finance/usdy';
export const USDY_LOGO_URL = 'https://cdn.ondo.finance/tokens/logos/usdy_160x160.png';

/** Mock spot used only when STOCKS_MODE=mock. Live quotes come from Horizon. */
export const MOCK_USDY_USDC_PRICE = '1.1532';

export type SavingsRoute = 'sodax' | 'stellar_dex';

export function chooseSavingsRoute(tokens: { chain: string; symbol: string }[]): {
    route: SavingsRoute;
    reason: string;
} {
    const onStellar = tokens.some((t) => t.chain === 'stellar' && t.symbol.toUpperCase() === 'USDY');
    if (onStellar) {
        return { route: 'sodax', reason: 'SODAX lists USDY on Stellar, so the swap uses the SODAX swaps API.' };
    }
    return {
        route: 'stellar_dex',
        reason: 'SODAX lists USDY on Sui, not on Stellar. USDC and USDY trade directly on the Stellar DEX, so Stepay uses a Horizon strict-send path payment. Soroswap is not used.',
    };
}

/** Pull the APY figure that sits under the APY label on ondo.finance/usdy. */
export function parseOndoUsdyApy(html: string): number | null {
    const match = html.match(/APY<\/p>\s*<p[^>]*>\s*([0-9]+(?:\.[0-9]+)?)\s*%/i);
    if (!match) return null;
    const value = Number(match[1]);
    if (!Number.isFinite(value) || value < 0 || value > 100) return null;
    return value;
}

export type StrictSendRecord = {
    source_amount?: string;
    destination_amount?: string;
    path?: unknown[];
};

export function quoteFromStrictSend(record: StrictSendRecord): {
    sourceAmount: string;
    destinationAmount: string;
    direct: boolean;
} {
    const sourceAmount = record.source_amount ?? '';
    const destinationAmount = record.destination_amount ?? '';
    if (!/^\d+(\.\d+)?$/.test(sourceAmount) || !/^\d+(\.\d+)?$/.test(destinationAmount)) {
        throw new Error('Horizon did not return a USDC/USDY path.');
    }
    if (destinationAmount === '0' || destinationAmount.startsWith('0.0000000')) {
        throw new Error('The Stellar DEX path returned no USDY.');
    }
    return {
        sourceAmount,
        destinationAmount,
        direct: !record.path || record.path.length === 0,
    };
}
