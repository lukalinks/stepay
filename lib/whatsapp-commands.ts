import { parsePositiveDecimal } from '@/lib/parse-amount';
import { isValidZambianPhone, normalizeZambianPhone } from '@/lib/phone';
import { formatTxStatus, formatTxType } from '@/lib/tx-status';

export type BotAsset = 'usdc' | 'xlm';

export type BotCommandName =
    | 'menu'
    | 'balance'
    | 'history'
    | 'receive'
    | 'rates'
    | 'request'
    | 'send'
    | 'cashout'
    | 'unknown';

export type ParsedBotCommand = {
    name: BotCommandName;
    amount?: number;
    phone?: string;
    note?: string;
    asset?: BotAsset;
    raw: string;
};

export type BotSessionState = 'idle' | 'awaiting_request' | 'awaiting_send' | 'awaiting_cashout';

const MENU_ALIASES = new Set(['menu', 'help', 'hi', 'hello', 'hey', 'start', 'hola']);
const BALANCE_ALIASES = new Set(['balance', 'bal', 'wallet']);
const HISTORY_ALIASES = new Set(['history', 'activity', 'txs', 'transactions', 'tx']);
const RECEIVE_ALIASES = new Set(['receive', 'link', 'paylink', 'pay-link', 'deposit']);
const RATES_ALIASES = new Set(['rates', 'rate', 'fx', 'price']);
const REQUEST_ALIASES = new Set(['request', 'req', 'ask']);
const SEND_ALIASES = new Set(['send', 'pay', 'transfer']);
const CASHOUT_ALIASES = new Set(['cashout', 'cash-out', 'cash', 'sell', 'withdraw']);

const INTERACTIVE_MAP: Record<string, BotCommandName> = {
    menu_balance: 'balance',
    menu_history: 'history',
    menu_receive: 'receive',
    menu_request: 'request',
    menu_send: 'send',
    menu_cashout: 'cashout',
    menu_rates: 'rates',
    menu_help: 'menu',
    balance: 'balance',
    history: 'history',
    receive: 'receive',
    request: 'request',
    send: 'send',
    cashout: 'cashout',
    rates: 'rates',
};

function tokenize(raw: string): string[] {
    return raw.trim().split(/\s+/).filter(Boolean);
}

function looksLikePhone(token: string): boolean {
    const digits = token.replace(/\D/g, '');
    return digits.length >= 9 && digits.length <= 15;
}

function parseAssetToken(token: string): BotAsset | undefined {
    const t = token.toLowerCase();
    if (t === 'usdc' || t === 'usd') return 'usdc';
    if (t === 'xlm' || t === 'lumen' || t === 'lumens') return 'xlm';
    return undefined;
}

function parseAmountPhoneRest(tokens: string[]): {
    amount?: number;
    phone?: string;
    asset?: BotAsset;
    note?: string;
} {
    let amount: number | undefined;
    let phone: string | undefined;
    let asset: BotAsset | undefined;
    const noteParts: string[] = [];

    for (const token of tokens) {
        const assetToken = parseAssetToken(token);
        if (assetToken && !asset) {
            asset = assetToken;
            continue;
        }
        if (amount == null) {
            const n = parsePositiveDecimal(token);
            if (n != null) {
                amount = n;
                continue;
            }
        }
        if (!phone && looksLikePhone(token)) {
            phone = token;
            continue;
        }
        noteParts.push(token);
    }

    return {
        amount,
        phone,
        asset,
        note: noteParts.length ? noteParts.join(' ').slice(0, 140) : undefined,
    };
}

export function commandFromInteractiveId(idOrTitle: string): ParsedBotCommand | null {
    const key = idOrTitle.trim().toLowerCase();
    const name = INTERACTIVE_MAP[key];
    if (!name) return null;
    return { name, raw: idOrTitle };
}

export function parseWhatsAppCommand(rawInput: string, session: BotSessionState = 'idle'): ParsedBotCommand {
    const raw = rawInput.trim();
    if (!raw) return { name: 'unknown', raw };

    const interactive = commandFromInteractiveId(raw);
    if (interactive) return interactive;

    const tokens = tokenize(raw);
    const head = tokens[0]?.toLowerCase() ?? '';
    const rest = tokens.slice(1);

    if (MENU_ALIASES.has(head) && rest.length === 0) return { name: 'menu', raw };
    if (BALANCE_ALIASES.has(head)) return { name: 'balance', raw };
    if (HISTORY_ALIASES.has(head)) return { name: 'history', raw };
    if (RECEIVE_ALIASES.has(head) && head !== 'pay') return { name: 'receive', raw };
    if (RATES_ALIASES.has(head)) return { name: 'rates', raw };

    if (REQUEST_ALIASES.has(head) || (session === 'awaiting_request' && !SEND_ALIASES.has(head) && !CASHOUT_ALIASES.has(head))) {
        const parsed = parseAmountPhoneRest(REQUEST_ALIASES.has(head) ? rest : tokens);
        return { name: 'request', raw, ...parsed };
    }
    if (SEND_ALIASES.has(head) || session === 'awaiting_send') {
        const parsed = parseAmountPhoneRest(SEND_ALIASES.has(head) ? rest : tokens);
        return { name: 'send', raw, asset: parsed.asset, amount: parsed.amount, phone: parsed.phone };
    }
    if (CASHOUT_ALIASES.has(head) || session === 'awaiting_cashout') {
        const parsed = parseAmountPhoneRest(CASHOUT_ALIASES.has(head) ? rest : tokens);
        return { name: 'cashout', raw, asset: parsed.asset, amount: parsed.amount };
    }

    if (RECEIVE_ALIASES.has(head)) return { name: 'receive', raw };

    return { name: 'unknown', raw };
}

export function appOrigin(): string {
    return (
        process.env.AUTH_URL?.replace(/\/$/, '') ||
        (process.env.NODE_ENV === 'production' ? 'https://stepay.pro' : 'http://localhost:3000')
    );
}

export function publicSignupUrl(): string {
    return 'https://stepay.pro';
}

export function sendDeepLink(opts: { amount?: number; phone?: string; asset?: BotAsset }): string {
    const url = new URL('/dashboard/send', `${appOrigin()}/`);
    if (opts.amount != null) url.searchParams.set('amount', String(opts.amount));
    if (opts.phone) url.searchParams.set('phone', displayPhoneForDeepLink(opts.phone));
    url.searchParams.set('asset', opts.asset ?? 'usdc');
    return url.toString();
}

export function cashoutDeepLink(opts: { amount?: number; asset?: BotAsset }): string {
    const url = new URL('/dashboard/sell', `${appOrigin()}/`);
    if (opts.amount != null) url.searchParams.set('amount', String(opts.amount));
    url.searchParams.set('asset', opts.asset ?? 'usdc');
    return url.toString();
}

export function requestDeepLink(opts: { amount?: number; phone?: string; note?: string; asset?: BotAsset }): string {
    const url = new URL('/dashboard/request', `${appOrigin()}/`);
    if (opts.amount != null) url.searchParams.set('amount', String(opts.amount));
    if (opts.phone) url.searchParams.set('phone', displayPhoneForDeepLink(opts.phone));
    if (opts.note) url.searchParams.set('note', opts.note);
    url.searchParams.set('asset', opts.asset ?? 'usdc');
    return url.toString();
}

export function claimDeepLink(token: string): string {
    return `${appOrigin()}/claim/${encodeURIComponent(token)}`;
}

export function displayPhoneForDeepLink(phone: string): string {
    if (isValidZambianPhone(phone)) {
        return normalizeZambianPhone(phone).slice(3);
    }
    return phone.replace(/\D/g, '');
}

export function formatCryptoAmount(amount: number, asset: string): string {
    const n = Number(amount) || 0;
    const code = asset.toLowerCase();
    if (code === 'usdc' || code === 'usdt0') return n.toFixed(2);
    if (n >= 1) return parseFloat(n.toFixed(4)).toString();
    if (n >= 0.0001) return parseFloat(n.toFixed(6)).toString();
    return n.toFixed(7);
}

export function txDirection(type: string): 'in' | 'out' | 'swap' {
    const t = type.toUpperCase();
    if (t === 'BUY' || t === 'RECEIVE' || t === 'DEPOSIT' || t === 'CHECKOUT_MM') return 'in';
    if (t === 'SWAP') return 'swap';
    return 'out';
}

export function formatHistoryLine(tx: {
    type: string;
    asset?: string | null;
    amount: number;
    status: string;
    createdAt: string | Date;
}): string {
    const asset = (tx.asset || 'xlm').toUpperCase();
    const dir = txDirection(tx.type);
    const arrow = dir === 'in' ? '↓' : dir === 'swap' ? '↔' : '↑';
    const when = new Date(tx.createdAt);
    const date = Number.isNaN(when.getTime())
        ? ''
        : when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    return `${arrow} ${formatTxType(tx.type)} ${formatCryptoAmount(tx.amount, tx.asset || 'xlm')} ${asset} · ${formatTxStatus(tx.status, tx.type, tx.asset || undefined)}${date ? ` · ${date}` : ''}`;
}

export const MENU_LIST_ROWS = [
    { id: 'menu_balance', title: 'Balance', description: 'USDC and XLM in your wallet' },
    { id: 'menu_history', title: 'Recent activity', description: 'Last 5 transactions' },
    { id: 'menu_receive', title: 'Receive / Pay link', description: 'Share your Stepay pay link' },
    { id: 'menu_request', title: 'Request money', description: 'Ask someone to pay you' },
    { id: 'menu_send', title: 'Send money', description: 'Open Stepay to review and sign' },
    { id: 'menu_cashout', title: 'Cash out', description: 'Withdraw to mobile money' },
    { id: 'menu_rates', title: 'Rates', description: 'USDC/ZMW buy and sell' },
] as const;
