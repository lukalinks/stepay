/**
 * Local demo user for /stocks screenshots and mock trading.
 * Refuses to run when NODE_ENV=production.
 *
 *   DATABASE_URL=postgresql://stepay:stepay@127.0.0.1:5432/stepay node scripts/seed-stocks-demo.mjs
 *
 * Login: stocks.demo@stepay.test / stocks-demo-5189
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import postgres from 'postgres';
import * as StellarSdk from '@stellar/stellar-sdk';

if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to seed a demo user in production.');
    process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
try {
    const raw = readFileSync(join(root, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        const key = trimmed.slice(0, eq).trim();
        if (!process.env[key]) process.env[key] = trimmed.slice(eq + 1).trim();
    }
} catch {
    // DATABASE_URL may already be set
}

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
    console.error('DATABASE_URL is required.');
    process.exit(1);
}

const email = 'stocks.demo@stepay.test';
const password = 'stocks-demo-5189';
const sql = postgres(databaseUrl, { max: 1 });

const existing = await sql`SELECT id FROM users WHERE lower(email) = ${email} LIMIT 1`;
let userId = existing[0]?.id;
if (!userId) {
    const pair = StellarSdk.Keypair.random();
    const passwordHash = await bcrypt.hash(password, 10);
    const inserted = await sql`
        INSERT INTO users (
            email, phone_number, pin_hash, password_hash, wallet_public, wallet_secret,
            full_name, address, id_document_type, id_document_number, country_code, terms_accepted_at
        ) VALUES (
            ${email},
            ${'+260970000111'},
            ${'password-auth'},
            ${passwordHash},
            ${pair.publicKey()},
            ${null},
            ${'Demo Mwanza'},
            ${'12 Cairo Road, Lusaka'},
            ${'NRC'},
            ${'123456/78/1'},
            ${'ZM'},
            NOW()
        )
        RETURNING id
    `;
    userId = inserted[0].id;
    await sql`
        INSERT INTO transactions (user_id, type, amount_fiat, amount_xlm, status, reference, asset)
        VALUES (${userId}, 'BUY', 100, 4, 'COMPLETED', ${'SEED-STOCKS'}, 'usdc')
    `;
    console.log('Created', email, pair.publicKey());
} else {
    console.log('User already exists', email);
}

await sql`
    INSERT INTO product_eligibility (user_id, product, country_code, not_us_person, accepted_notice, blocked, confirmed_at)
    VALUES
        (${userId}, 'stock', 'ZM', true, true, false, NOW()),
        (${userId}, 'savings', 'ZM', true, true, false, NOW())
    ON CONFLICT (user_id, product) DO UPDATE SET
        confirmed_at = NOW(), blocked = false, not_us_person = true, accepted_notice = true
`;

const orders = [
    quoteOrder('stock', 'buy', 'AAPL', 'Apple', '0.42', '148.40', '353.3400', 'CAZSFDNSSR2RKJ2LIIB2Y4G4WOSYYKC4646EUJ63PQLDDHOVQYZ4HDTK'),
    quoteOrder('stock', 'buy', 'NVDA', 'NVIDIA', '0.18', '27.77', '154.2500', 'CCQFCT4FHJURUQ4RQA4NHYW5GQRHCBDXF33ADXZRTDTDVGKOJO3ZPEMY'),
    quoteOrder('stock', 'buy', 'MSFT', 'Microsoft', '0.05', '24.95', '499.0900', 'CA53FXC2RF3BNIGLCPE3PNS3SZ2AONVRKH46AIHPEJOA54LGI2DYSOAD'),
    quoteOrder('savings', 'buy', 'USDY', 'Ondo US Dollar Yield', '80', '91.20', '1.1400', 'CB3YA656OYIHU57657I5KGSBRHE5I3OZU4VFC22PYAOANFZHEWNYGAGP'),
];

await sql`DELETE FROM stock_orders WHERE user_id = ${userId} AND tx_hash LIKE 'seed-%'`;
for (const order of orders) {
    await sql`
        INSERT INTO stock_orders (
            user_id, product, side, symbol, token_address, token_decimals,
            input_symbol, output_symbol, amount_input, amount_currency,
            input_smallest, quoted_output_smallest, min_output_smallest, output_human, price_usd,
            status, mode, route, quote_json, tx_hash
        ) VALUES (
            ${userId}, ${order.product}, 'buy', ${order.symbol}, ${order.address}, 7,
            'USDC', ${order.symbol}, ${order.usdc}, 'USD',
            '0', '0', '0', ${order.amount}, ${order.price},
            'solved', 'mock', 'mock', ${sql.json(order.quote)}, ${'seed-' + order.symbol}
        )
    `;
}

console.log('Seeded holdings for', email);
console.log('Password:', password);
await sql.end();

function quoteOrder(product, side, symbol, name, amount, usdc, price, address) {
    return {
        product,
        symbol,
        amount,
        usdc,
        price,
        address,
        quote: {
            product,
            side,
            symbol,
            name,
            payAmount: usdc,
            paySymbol: 'USDC',
            payCurrency: 'USD',
            usdcAmount: usdc,
            receiveAmount: amount,
            receiveSymbol: symbol,
            priceUsd: price,
            minReceive: amount,
            slippageBps: 100,
            partnerFeeBps: 0,
            partnerFeeUsdc: '0',
            route: 'mock',
            routeReason: 'Seeded demo fill.',
            inputSmallest: '0',
            outputSmallest: '0',
            minOutputSmallest: '0',
            tokenAddress: address,
            tokenDecimals: 7,
            usdcAddress: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
        },
    };
}
