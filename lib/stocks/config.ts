export type StocksMode = 'mock' | 'live';

export class StocksConfigError extends Error {
    status = 409;
    constructor(message: string) {
        super(message);
        this.name = 'StocksConfigError';
    }
}

export function stocksEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    const value = (env.STOCKS_ENABLED ?? '').trim().toLowerCase();
    return value === '1' || value === 'true' || value === 'yes';
}

export function stocksMode(env: NodeJS.ProcessEnv = process.env): StocksMode {
    return (env.STOCKS_MODE ?? '').trim().toLowerCase() === 'live' ? 'live' : 'mock';
}

export function partnerFeeBps(env: NodeJS.ProcessEnv = process.env): number {
    const raw = (env.SODAX_PARTNER_FEE_BPS ?? '').trim();
    if (!raw) return 0;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) {
        throw new StocksConfigError('SODAX_PARTNER_FEE_BPS must be a whole number from 0 to 100.');
    }
    return n;
}

export function partnerFeeAddress(env: NodeJS.ProcessEnv = process.env): string {
    return (env.SODAX_PARTNER_ADDRESS ?? '').trim();
}

/** SODAX percentage fees are 1–100 basis points (100 = 1%). */
export function sodaxPartnerFee(env: NodeJS.ProcessEnv = process.env): { address: string; percentage: number } | null {
    const address = partnerFeeAddress(env);
    const bps = partnerFeeBps(env);
    if (!address || bps === 0) return null;
    if (bps > 100) {
        throw new StocksConfigError('SODAX partner fees cannot exceed 100 bps (1%).');
    }
    return { address, percentage: bps };
}

/**
 * True when this process is pointed at Stellar testnet.
 * The live VPS health payload can report `stellarTestnet: true` even when this
 * repo's /api/health does not. Operators mirror that with STELLAR_TESTNET=true.
 */
export function stellarHorizonIsTestnet(env: NodeJS.ProcessEnv = process.env): boolean {
    const flag = (env.STELLAR_TESTNET ?? '').trim().toLowerCase();
    if (flag === '1' || flag === 'true' || flag === 'yes') return true;
    const blob = [
        env.STELLAR_NETWORK,
        env.NEXT_PUBLIC_STELLAR_NETWORK,
        env.STELLAR_NETWORK_PASSPHRASE,
        env.HORIZON_URL,
        env.STELLAR_HORIZON_URL,
    ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
    return blob.includes('testnet') || blob.includes('test sdf') || blob.includes('horizon-testnet');
}

export function assertLiveStocksAllowed(env: NodeJS.ProcessEnv = process.env): void {
    if (stocksMode(env) === 'live' && stellarHorizonIsTestnet(env)) {
        throw new StocksConfigError(
            'Stocks live mode is off while Horizon is on testnet. SODAX is mainnet-only, and USDY on Stellar is a mainnet asset.'
        );
    }
}

export const DEFAULT_SLIPPAGE_BPS = 100;
export const SODAX_API_BASE = 'https://api.sodax.com';
