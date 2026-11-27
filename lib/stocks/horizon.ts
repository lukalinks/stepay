import * as StellarSdk from '@stellar/stellar-sdk';
import { USDC_ISSUER } from '@/lib/constants';
import { applySlippageBps, fromSmallestUnit, toSmallestUnit } from '@/lib/stocks/decimals';
import { quoteFromStrictSend } from '@/lib/stocks/usdy';
import { USDY_CODE, USDY_ISSUER } from '@/lib/stocks/usdy';

const HORIZON_URL = process.env.HORIZON_URL?.trim() || 'https://horizon.stellar.org';

function server() {
    return new StellarSdk.Horizon.Server(HORIZON_URL);
}

export function usdcAsset() {
    return new StellarSdk.Asset('USDC', USDC_ISSUER);
}

export function usdyAsset() {
    return new StellarSdk.Asset(USDY_CODE, USDY_ISSUER);
}

type BalanceLine = {
    asset_type: string;
    balance: string;
    asset_code?: string;
    asset_issuer?: string;
};

export async function loadClassicBalances(publicKey: string): Promise<BalanceLine[] | null> {
    try {
        const account = await server().loadAccount(publicKey);
        return account.balances as BalanceLine[];
    } catch {
        return null;
    }
}

export function classicBalance(balances: BalanceLine[] | null, code: string, issuer: string): string {
    const line = balances?.find((b) => b.asset_code === code && b.asset_issuer === issuer);
    return line?.balance ?? '0';
}

export function hasTrustline(balances: BalanceLine[] | null, code: string, issuer: string): boolean {
    return Boolean(balances?.some((b) => b.asset_code === code && b.asset_issuer === issuer));
}

export async function strictSendQuote(opts: {
    send: StellarSdk.Asset;
    sendAmount: string;
    dest: StellarSdk.Asset;
}): Promise<{ destinationAmount: string; minDestination: string; direct: boolean }> {
    const result = await server().strictSendPaths(opts.send, opts.sendAmount, [opts.dest]).call();
    const record = result.records[0];
    if (!record) throw new Error('No Stellar DEX path for this pair right now.');
    const parsed = quoteFromStrictSend({
        source_amount: record.source_amount,
        destination_amount: record.destination_amount,
        path: record.path,
    });
    const min = fromSmallestUnit(applySlippageBps(toSmallestUnit(parsed.destinationAmount), 100));
    return { destinationAmount: parsed.destinationAmount, minDestination: min, direct: parsed.direct };
}

async function unsignedXdr(publicKey: string, operation: StellarSdk.xdr.Operation): Promise<string> {
    const account = await server().loadAccount(publicKey);
    const tx = new StellarSdk.TransactionBuilder(account, {
        fee: '100',
        networkPassphrase: StellarSdk.Networks.PUBLIC,
    })
        .addOperation(operation)
        .setTimeout(180)
        .build();
    return tx.toXDR();
}

export async function buildTrustlineXdr(publicKey: string, asset: StellarSdk.Asset): Promise<string> {
    return unsignedXdr(
        publicKey,
        StellarSdk.Operation.changeTrust({ asset })
    );
}

export async function buildPathPaymentXdr(opts: {
    publicKey: string;
    send: StellarSdk.Asset;
    sendAmount: string;
    dest: StellarSdk.Asset;
    destMin: string;
}): Promise<string> {
    return unsignedXdr(
        opts.publicKey,
        StellarSdk.Operation.pathPaymentStrictSend({
            sendAsset: opts.send,
            sendAmount: opts.sendAmount,
            destination: opts.publicKey,
            destAsset: opts.dest,
            destMin: opts.destMin,
            path: [],
        })
    );
}

export async function signAndSubmitXdr(xdr: string, secret: string): Promise<string> {
    const keypair = StellarSdk.Keypair.fromSecret(secret);
    const tx = StellarSdk.TransactionBuilder.fromXDR(xdr, StellarSdk.Networks.PUBLIC);
    tx.sign(keypair);
    const result = await server().submitTransaction(tx);
    return result.hash;
}

/** Best-effort SAC balance. Contract tokens do not always show on classic Horizon balances. */
export async function readSacBalance(contractId: string, publicKey: string): Promise<string | null> {
    if (!contractId.startsWith('C')) return null;
    try {
        const rpc = new StellarSdk.rpc.Server(process.env.STELLAR_RPC_URL?.trim() || 'https://soroban-rpc.stellar.org');
        const account = new StellarSdk.Account(publicKey, '0');
        const tx = new StellarSdk.TransactionBuilder(account, {
            fee: '100',
            networkPassphrase: StellarSdk.Networks.PUBLIC,
        })
            .addOperation(new StellarSdk.Contract(contractId).call('balance', new StellarSdk.Address(publicKey).toScVal()))
            .setTimeout(30)
            .build();
        const sim = await rpc.simulateTransaction(tx);
        if (StellarSdk.rpc.Api.isSimulationError(sim)) return null;
        const retval = 'result' in sim ? sim.result?.retval : undefined;
        if (!retval) return null;
        const native = StellarSdk.scValToNative(retval);
        const raw = typeof native === 'bigint' ? native.toString() : String(native);
        if (!/^\d+$/.test(raw)) return null;
        return fromSmallestUnit(raw, 7);
    } catch {
        return null;
    }
}
