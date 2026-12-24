import { randomBytes } from 'crypto';
import { sql } from '@/lib/db';
import { LencoService } from '@/lib/lenco';
import { getRates, getFees, getLimits, zmwToCrypto } from '@/lib/rates';
import { formatPhoneE164ForMarket, isValidPhoneForMarket } from '@/lib/phone';
import { getUserMarket } from '@/lib/user-market';
import { saveDepositPhoneDetails } from '@/lib/user-phone';
import { StellarService } from '@/lib/stellar';
import { prepareUsdcDepositWallet } from '@/lib/usdc-deposit-ready';
import { quoteWalletActivation } from '@/lib/wallet-activation';
import { assertPlatformDepositLiquidity, DEPOSIT_UNAVAILABLE_MESSAGE } from '@/lib/liquidity';
import { marketSupportsPayment } from '@/lib/markets';

export async function createWhatsAppBuy(opts: {
    userId: string;
    amountZmw: number;
    phone: string;
    operator: 'mtn' | 'airtel' | 'zamtel';
    asset: 'xlm' | 'usdc';
}): Promise<{ reference: string; chargeAmount: number; amountCrypto: number; reused: boolean; message: string }> {
    const market = await getUserMarket(opts.userId);
    if (!marketSupportsPayment(market.countryCode, 'mobile_money')) {
        throw new Error('Mobile money deposits are not available in your country yet.');
    }
    if (!Number.isFinite(opts.amountZmw) || opts.amountZmw <= 0) {
        throw new Error('Enter a valid deposit amount.');
    }
    if (!isValidPhoneForMarket(opts.phone, market.countryCode)) {
        throw new Error('Enter a valid mobile money number.');
    }
    const phone = formatPhoneE164ForMarket(opts.phone, market.countryCode);

    const userRows = await sql`SELECT wallet_public FROM users WHERE id = ${opts.userId} LIMIT 1`;
    const walletPublic = String((userRows[0] as { wallet_public?: string } | undefined)?.wallet_public ?? '').trim();
    if (!walletPublic) throw new Error('Wallet not found.');

    const [rates, fees, limits] = await Promise.all([getRates(), getFees(), getLimits()]);
    const amountCrypto = zmwToCrypto(opts.amountZmw, opts.asset, rates, fees);
    if (opts.amountZmw < limits.min_deposit_zmw) {
        throw new Error(`Minimum ZMW ${limits.min_deposit_zmw} per deposit.`);
    }
    if (opts.amountZmw > limits.max_deposit_zmw) {
        throw new Error(`Maximum ZMW ${limits.max_deposit_zmw} per deposit.`);
    }

    const accountExists = await StellarService.accountExists(walletPublic);
    if (!accountExists && opts.asset === 'xlm' && amountCrypto < 1) {
        throw new Error('Your first deposit must buy at least 1 XLM.');
    }

    const activation = await quoteWalletActivation(walletPublic, opts.asset, rates);
    const chargeAmount = opts.amountZmw + activation.fiat;

    try {
        await assertPlatformDepositLiquidity({
            asset: opts.asset,
            amountCrypto,
            activationXlm: activation.xlm,
        });
    } catch (err) {
        throw new Error(err instanceof Error && err.message ? err.message : DEPOSIT_UNAVAILABLE_MESSAGE);
    }

    const recentDup = await sql`
        SELECT reference, activation_fiat
        FROM transactions
        WHERE user_id = ${opts.userId}
          AND type = 'BUY'
          AND status = 'PENDING'
          AND asset = ${opts.asset}
          AND amount_fiat = ${opts.amountZmw}
          AND created_at > NOW() - INTERVAL '3 minutes'
        ORDER BY created_at DESC
        LIMIT 1
    `;
    const dup = recentDup[0] as { reference: string; activation_fiat: number } | undefined;
    if (dup?.reference) {
        return {
            reference: dup.reference,
            chargeAmount: opts.amountZmw + Number(dup.activation_fiat || 0),
            amountCrypto,
            reused: true,
            message: 'Payment request already sent. Approve the prompt on your phone.',
        };
    }

    if (opts.asset === 'usdc') {
        const prepared = await prepareUsdcDepositWallet(opts.userId);
        if (!prepared.ok && (prepared.code === 'no_wallet' || prepared.code === 'no_user')) {
            throw new Error(prepared.error);
        }
    }

    const reference = `REF-${randomBytes(12).toString('hex')}`;
    const txRows = await sql`
        INSERT INTO transactions (
            user_id, type, amount_fiat, amount_xlm, status, reference, asset,
            activation_xlm, activation_fiat
        )
        VALUES (
            ${opts.userId}, 'BUY', ${opts.amountZmw}, ${amountCrypto}, 'PENDING',
            ${reference}, ${opts.asset}, ${activation.xlm}, ${activation.fiat}
        )
        RETURNING id
    `;
    if (!txRows[0]) throw new Error('Failed to create deposit.');

    try {
        await LencoService.createCollection({
            amount: chargeAmount,
            phone,
            operator: opts.operator,
            reference,
            country: market.lencoCountryCode,
            currency: market.currency,
        });
    } catch (lencoError: unknown) {
        const msg =
            lencoError && typeof lencoError === 'object' && 'message' in lencoError
                ? String((lencoError as { message?: string }).message)
                : 'Mobile money collection failed';
        await sql`DELETE FROM transactions WHERE id = ${(txRows[0] as { id: string }).id}`;
        throw new Error(msg);
    }

    await saveDepositPhoneDetails(opts.userId, phone, opts.operator, market.countryCode).catch(() => {});

    return {
        reference,
        chargeAmount,
        amountCrypto,
        reused: false,
        message: `Approve ZMW ${chargeAmount.toFixed(2)} on your phone. ${opts.asset.toUpperCase()} credits after payment confirms.`,
    };
}
