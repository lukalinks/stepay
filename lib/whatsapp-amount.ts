import { parsePositiveDecimal } from '@/lib/parse-amount';

const MAX_STELLAR_AMOUNT = 1_000_000_000;
const MAX_ZMW_AMOUNT = 50_000;

export function parseStellarAmount(value: unknown, asset: 'usdc' | 'xlm' = 'usdc'): number | null {
    if (typeof value === 'string' && /[-+]/.test(value.replace(/^\+/, ''))) return null;
    if (typeof value === 'number' && (!Number.isFinite(value) || value <= 0)) return null;
    const n = parsePositiveDecimal(value);
    if (n == null) return null;
    if (!Number.isFinite(n) || n <= 0 || n > MAX_STELLAR_AMOUNT) return null;
    const decimals = asset === 'usdc' ? 7 : 7;
    const scaled = Math.round(n * 10 ** decimals) / 10 ** decimals;
    if (Math.abs(scaled - n) > 1e-10) return null;
    const raw = String(value ?? '');
    const frac = raw.includes('.') ? raw.split('.')[1]?.replace(/\D/g, '') ?? '' : '';
    if (frac.length > 7) return null;
    if (asset === 'usdc' && n < 1) return null;
    if (asset === 'xlm' && n < 0.1) return null;
    return scaled;
}

export function parseZmwAmount(value: unknown): number | null {
    if (typeof value === 'string' && value.includes('-')) return null;
    const n = parsePositiveDecimal(typeof value === 'string' ? value.replace(/zmw/gi, '').trim() : value);
    if (n == null || !Number.isFinite(n) || n <= 0 || n > MAX_ZMW_AMOUNT) return null;
    return Math.round(n * 100) / 100;
}

export function isValidEmail(email: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && email.trim().length <= 120;
}
