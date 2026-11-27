# Stepay Stocks and Savings

Stocks and savings live inside the Stepay app at `/stocks`. They use the signed-in Stepay session and the Stellar wallet the user already has. Cash in and cash out stay on the existing mobile-money and MoneyGram screens. These screens only spend and receive USDC that is already in that wallet.

Both features are off until you set `STOCKS_ENABLED=true`. `STOCKS_MODE` defaults to `mock`, which simulates quotes and fills and does not broadcast to Stellar or SODAX.

## Environment

| Variable | Default | Role |
| --- | --- | --- |
| `STOCKS_ENABLED` | false | Turns `/stocks` and its APIs on. `true`, `1`, or `yes`. |
| `STOCKS_MODE` | `mock` | `mock` simulates. `live` calls SODAX mainnet and Stellar mainnet. |
| `SODAX_API_KEY` | empty | Sent only from the server as `x-api-key`. Optional for public GETs. Never prefix it with `NEXT_PUBLIC_`. |
| `SODAX_PARTNER_FEE_BPS` | 0 | Optional partner fee. SODAX allows 1–100 (100 = 1%). Above 100 is rejected. |
| `SODAX_PARTNER_ADDRESS` | empty | Hub payout address for that fee. Both fee and address are required or the fee is omitted. |
| `STELLAR_TESTNET` | unset | Set `true` when the VPS health check reports `stellarTestnet: true`. |
| `HORIZON_URL` | `https://horizon.stellar.org` | Used for USDY path payments and trustlines. A testnet host blocks live mode. |
| `STELLAR_NETWORK_PASSPHRASE` | public network | A passphrase containing "Test" blocks live mode. |
| `STELLAR_RPC_URL` | `https://soroban-rpc.stellar.org` | Best-effort balance read for stock contracts. |

## How to enable

1. Apply migrations (`node scripts/setup-db.mjs`), including `db/migrations/00029_stock_orders.sql`.
2. Set `STOCKS_ENABLED=true`.
3. Leave `STOCKS_MODE=mock` until the wallet is on Stellar **mainnet** and you have tried a small live order.
4. Restart the app. `/stocks` then shows portfolio, markets, a stock, buy/sell, orders, and Savings.

Mock mode still uses the real confirm-then-sign path: email code, then the unlocked self-custody wallet (or the server, for older hosted wallets). The signature is not submitted to the network. The dev server prints the code and returns `devConfirmCode` when email is not configured.

`node scripts/seed-stocks-demo.mjs` creates a local user `stocks.demo@stepay.test` / `stocks-demo-5189` with sample holdings. It refuses to run when `NODE_ENV=production`.

## SODAX stocks

Live stock buys and sells are USDC ↔ one stock on Stellar. Stock-to-stock is rejected. Tokens come from `GET https://api.sodax.com/v1/swaps/tokens` (stellar group, `isRwa: true`). USDC is the Stellar USDC contract in that same list, not the Circle issuer account.

The order is: quote → deadline → allowance/trustline → intent → user signs → `submit-tx` → poll status. Amounts are integer strings in the token's smallest unit. Stellar stocks use 7 decimals. Slippage defaults to 100 bps and is applied with integer math. `minOutputAmount` is never zero.

A solver on the SODAX marketplace fills the order. Stepay does not custody the swap and does not run a solver.

Charts use `GET /v1/be/oracle/candles`. List prices use `GET /v1/intent/oracle`.

## Mainnet only

SODAX has no testnet. USDY on Stellar is a mainnet asset. Live mode throws if any of these look like testnet:

- `STELLAR_TESTNET=true`
- `HORIZON_URL` or `STELLAR_HORIZON_URL` contains `testnet`
- `STELLAR_NETWORK` or `STELLAR_NETWORK_PASSPHRASE` contains `test` / `testnet`

The GitHub copy of `/api/health` does not yet include `stellarTestnet`. The live VPS is ahead of this repo and currently reports `stellarTestnet: true`. On that server, set `STELLAR_TESTNET=true` (or point Horizon at testnet) so Stocks live mode stays off. Do not point mock users at mainnet by accident, and do not point live mode at testnet: the trustlines and contracts will not match.

## USDY savings

Official asset, read from [ondo.finance/.well-known/stellar.toml](https://ondo.finance/.well-known/stellar.toml) and checked against [docs.ondo.finance/addresses](https://docs.ondo.finance/addresses):

- Code: `USDY`
- Issuer: `GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6`
- Stellar asset contract: `CB3YA656OYIHU57657I5KGSBRHE5I3OZU4VFC22PYAOANFZHEWNYGAGP`

APY is read from the figure under the APY label on [ondo.finance/usdy](https://ondo.finance/usdy). If that page cannot be read, the screen says **APY unavailable**. Nothing is hardcoded as the live yield.

SODAX lists USDY on Sui, not in the Stellar token group. Horizon strict-send returns a **direct** USDC → USDY path (empty path), so savings swaps are Stellar DEX path payments (`pathPaymentStrictSend`) between Circle USDC (`GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`) and the USDY issuer above. Soroswap is not used. If SODAX later lists USDY on Stellar, `chooseSavingsRoute` switches to the SODAX flow.

Buying USDY opens a classic trustline to the Ondo issuer when the account does not have one. The same email-code then wallet-sign flow covers the trustline and the path payment.

The balance shown in live mode is the USDY trustline balance. Value is balance × the DEX price (USDC per USDY). Accrued value is that value minus USDC spent on solved savings orders. USDY's price rises as yield accrues; it is not a rebasing balance.

Ondo offers USDY to non-US persons. Stepay blocks:

- US persons and the prohibited list (Afghanistan, Belarus, Canada, Cuba, North Korea, Iran, Libya, Myanmar, Russia, Somalia, South Sudan, Sudan, Syria, Venezuela, and the United States).
- Ukraine entirely, because Ondo prohibits Crimea, Donetsk, Luhansk, Kherson, Zaporizhzhia, and Sevastopol, and Stepay cannot tell those regions apart.
- Countries where Ondo requires a qualified or professional investor (including the EEA, UK, Switzerland, Brazil, Hong Kong, Malaysia, and Singapore). Stepay cannot verify that status.

Minting and redeeming with Ondo is not done in this screen. Ondo's docs say Stellar mint/redeem is arranged with Ondo and has a $5,000 minimum.

## What the user sees

1. Eligibility, once, with the issuer notice.
2. Amount in ZMW or USD (or a token amount to sell) and a quote with fee, slippage, and minimum received.
3. The same confirm-then-sign pattern as send and swap: 6-digit email code, then the browser signs from the unlocked self-custody wallet, or the server signs for a hosted wallet.
4. Order status. Rows live in `stock_orders`. Eligibility lives in `product_eligibility`.

Stock tokens are debt securities issued by Robinhood Assets (Jersey) Ltd. They give economic exposure. They are not shares.

## Tests

```bash
npm run test:stocks
```

Covers the SODAX client with a fake `fetch`, both eligibility lists, 7-decimal math, the order state machine, the USDY route choice, the APY parser, and the testnet guard.

## VPS deploy (do not run from this change)

1. Pull the release onto the app host. Do not switch Horizon or DNS as part of this.
2. Add the env vars above. Leave `STOCKS_ENABLED` unset or `false` until you mean to show the screens.
3. Keep `STOCKS_MODE=mock` while `stellarTestnet` is true. Set `STELLAR_TESTNET=true` so a later `STOCKS_MODE=live` cannot start.
4. Run `node scripts/setup-db.mjs` so `00029_stock_orders.sql` is applied. It only adds tables.
5. Put `SODAX_API_KEY` in the server env, not in the client bundle. Restart the Node process the VPS already uses.
6. When the wallet host is Stellar mainnet, set `STELLAR_TESTNET=false`, `HORIZON_URL=https://horizon.stellar.org`, and only then consider `STOCKS_MODE=live`. Try a small USDC amount first.
