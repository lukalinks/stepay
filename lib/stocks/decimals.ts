/** Stellar classic assets and Stellar stock tokens use 7 decimal places. */

export const STELLAR_DECIMALS = 7;

const AMOUNT_RE = /^\d+(\.\d+)?$/;

export class DecimalError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'DecimalError';
    }
}

function assertDecimals(decimals: number): void {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
        throw new DecimalError('Unsupported decimals');
    }
}

/** Floor a human decimal into an integer smallest-unit string. */
export function toSmallestUnit(amount: string, decimals = STELLAR_DECIMALS): string {
    assertDecimals(decimals);
    const s = amount.trim();
    if (!AMOUNT_RE.test(s)) throw new DecimalError('Invalid amount');
    const [whole, frac = ''] = s.split('.');
    const padded = (frac + '0'.repeat(decimals)).slice(0, decimals);
    const scale = BigInt(10) ** BigInt(decimals);
    return (BigInt(whole) * scale + BigInt(padded || '0')).toString();
}

/** Integer smallest units to a trimmed human decimal. */
export function fromSmallestUnit(amount: string, decimals = STELLAR_DECIMALS): string {
    assertDecimals(decimals);
    if (!/^\d+$/.test(amount)) throw new DecimalError('Invalid smallest unit');
    const value = BigInt(amount);
    const scale = BigInt(10) ** BigInt(decimals);
    const whole = value / scale;
    const frac = (value % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
    return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

/** Floor `quoted * (10_000 - bps) / 10_000`. Never returns a larger amount. */
export function applySlippageBps(quotedSmallest: string, slippageBps: number): string {
    if (!/^\d+$/.test(quotedSmallest)) throw new DecimalError('Invalid quoted amount');
    if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10_000) {
        throw new DecimalError('Invalid slippage');
    }
    const quoted = BigInt(quotedSmallest);
    return ((quoted * BigInt(10000 - slippageBps)) / BigInt(10000)).toString();
}

/** Floor `amount * bps / 10_000` in smallest units. */
export function feeFromBps(amountSmallest: string, bps: number): string {
    if (!/^\d+$/.test(amountSmallest)) throw new DecimalError('Invalid amount');
    if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) throw new DecimalError('Invalid fee');
    return ((BigInt(amountSmallest) * BigInt(bps)) / BigInt(10000)).toString();
}

/**
 * Human `amount / rate`, returned as a human decimal floored to `decimals`.
 * Used for ZMW → USDC (USDC treated as 1 USD).
 */
export function divideHuman(amount: string, rate: string, decimals = STELLAR_DECIMALS): string {
    const numerator = BigInt(toSmallestUnit(amount, decimals));
    const denominator = BigInt(toSmallestUnit(rate, decimals));
    if (denominator === BigInt(0)) throw new DecimalError('Rate is zero');
    const scale = BigInt(10) ** BigInt(decimals);
    return fromSmallestUnit(((numerator * scale) / denominator).toString(), decimals);
}

/** Human `amount * price`, floored to `decimals`. */
export function multiplyHuman(amount: string, price: string, decimals = STELLAR_DECIMALS): string {
    const a = BigInt(toSmallestUnit(amount, decimals));
    const p = BigInt(toSmallestUnit(price, decimals));
    const scale = BigInt(10) ** BigInt(decimals);
    return fromSmallestUnit(((a * p) / scale).toString(), decimals);
}

/** Human subtraction that floors at zero. Both values share `decimals`. */
export function subtractHuman(a: string, b: string, decimals = STELLAR_DECIMALS): string {
    const left = BigInt(toSmallestUnit(a, decimals));
    const right = BigInt(toSmallestUnit(b, decimals));
    const diff = left > right ? left - right : BigInt(0);
    return fromSmallestUnit(diff.toString(), decimals);
}

export function compareHuman(a: string, b: string, decimals = STELLAR_DECIMALS): number {
    const left = BigInt(toSmallestUnit(a, decimals));
    const right = BigInt(toSmallestUnit(b, decimals));
    if (left === right) return 0;
    return left > right ? 1 : -1;
}
