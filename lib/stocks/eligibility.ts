/**
 * Jurisdiction gates.
 * Stocks: Robinhood / SODAX restricted list from the product brief.
 * Savings: Ondo USDY prohibited list plus jurisdictions that require a
 * qualified-investor status Stepay cannot verify.
 * https://docs.ondo.finance/general-access-products/usdy/eligibility
 */

export type EligibilityDecision = {
    allowed: boolean;
    blocked: boolean;
    reason: string | null;
};

const STOCK_BLOCKED = new Set([
    'US',
    'CA',
    'GB',
    'UK',
    'CH',
    'CU',
    'BY',
    'IR',
    'KP',
    'RU',
    'SY',
    'UA',
    'SS',
    'SD',
    'MM',
    'VE',
]);

/** Ondo: outright prohibition on subscribing, acquiring, or redeeming USDY. */
const USDY_PROHIBITED = new Set([
    'AF',
    'BY',
    'CA',
    'CU',
    'KP',
    'IR',
    'LY',
    'MM',
    'RU',
    'SO',
    'SS',
    'SD',
    'SY',
    'VE',
    'US',
    'UA',
]);

/**
 * Ondo allows these only for professional / qualified investors.
 * Stepay does not verify that status, so Savings stays closed.
 */
const USDY_QUALIFIED_ONLY = new Set([
    'BR',
    'HK',
    'MY',
    'SG',
    'CH',
    'GB',
    'UK',
    // EEA (EU + Iceland, Liechtenstein, Norway)
    'AT',
    'BE',
    'BG',
    'HR',
    'CY',
    'CZ',
    'DK',
    'EE',
    'FI',
    'FR',
    'DE',
    'GR',
    'HU',
    'IS',
    'IE',
    'IT',
    'LV',
    'LI',
    'LT',
    'LU',
    'MT',
    'NL',
    'NO',
    'PL',
    'PT',
    'RO',
    'SK',
    'SI',
    'ES',
    'SE',
]);

const NAMES: Record<string, string> = {
    'UNITED STATES': 'US',
    USA: 'US',
    AMERICA: 'US',
    CANADA: 'CA',
    'UNITED KINGDOM': 'GB',
    UK: 'GB',
    BRITAIN: 'GB',
    SWITZERLAND: 'CH',
    CUBA: 'CU',
    BELARUS: 'BY',
    IRAN: 'IR',
    'NORTH KOREA': 'KP',
    "KOREA, DEMOCRATIC PEOPLE'S REPUBLIC OF": 'KP',
    'DEMOCRATIC REPUBLIC OF KOREA': 'KP',
    RUSSIA: 'RU',
    'RUSSIAN FEDERATION': 'RU',
    SYRIA: 'SY',
    UKRAINE: 'UA',
    'SOUTH SUDAN': 'SS',
    SUDAN: 'SD',
    MYANMAR: 'MM',
    BURMA: 'MM',
    VENEZUELA: 'VE',
    AFGHANISTAN: 'AF',
    LIBYA: 'LY',
    SOMALIA: 'SO',
    BRAZIL: 'BR',
    'HONG KONG': 'HK',
    MALAYSIA: 'MY',
    SINGAPORE: 'SG',
    ZAMBIA: 'ZM',
};

export function normalizeJurisdiction(input: string | null | undefined): string {
    const raw = (input ?? '').trim().toUpperCase();
    if (!raw) return '';
    if (/^[A-Z]{2}$/.test(raw)) return raw === 'UK' ? 'GB' : raw;
    return NAMES[raw] ?? raw;
}

export function stockEligibility(country: string | null | undefined, notUsPerson: boolean): EligibilityDecision {
    const code = normalizeJurisdiction(country);
    if (!notUsPerson || code === 'US') {
        return {
            allowed: false,
            blocked: true,
            reason: 'Stock tokens are not available to US persons or people in the United States.',
        };
    }
    if (code && STOCK_BLOCKED.has(code)) {
        return {
            allowed: false,
            blocked: true,
            reason: 'Stock tokens are not available in your country.',
        };
    }
    return { allowed: true, blocked: false, reason: null };
}

export function savingsEligibility(country: string | null | undefined, notUsPerson: boolean): EligibilityDecision {
    const code = normalizeJurisdiction(country);
    if (!notUsPerson || code === 'US') {
        return {
            allowed: false,
            blocked: true,
            reason: 'USDY is only for non-US persons. US persons cannot buy or redeem it.',
        };
    }
    if (code && USDY_PROHIBITED.has(code)) {
        return {
            allowed: false,
            blocked: true,
            reason:
                code === 'UA'
                    ? 'Ondo prohibits USDY in Crimea, Donetsk, Luhansk, Kherson, Zaporizhzhia, and Sevastopol. Stepay cannot tell those regions apart, so Savings is closed for Ukraine.'
                    : 'Ondo prohibits USDY in your country.',
        };
    }
    if (code && USDY_QUALIFIED_ONLY.has(code)) {
        return {
            allowed: false,
            blocked: true,
            reason:
                'Ondo only allows USDY in your country for qualified or professional investors. Stepay cannot verify that status, so Savings is closed here.',
        };
    }
    return { allowed: true, blocked: false, reason: null };
}

export const STOCK_BLOCKED_CODES = [...STOCK_BLOCKED].filter((c) => c !== 'UK');
export const USDY_PROHIBITED_CODES = [...USDY_PROHIBITED];
export const USDY_QUALIFIED_ONLY_CODES = [...USDY_QUALIFIED_ONLY].filter((c) => c !== 'UK');
