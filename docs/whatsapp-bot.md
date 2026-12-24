# Stepay WhatsApp bot

Users can run Stepay from WhatsApp: sign up, claim, check balances, send, buy with mobile money, cash out, swap, request money, and manage a WhatsApp PIN.

Money movement (send, cash out, swap, claim) always shows a summary and requires the WhatsApp PIN. PINs and private keys are never echoed or logged.

## Webhook URL

Meta Developer Console → WhatsApp → Configuration:

| Field | Value |
|---|---|
| Callback URL | `https://stepay.pro/api/hooks/whatsapp` |
| Verify token | `WHATSAPP_VERIFY_TOKEN` |
| Webhook fields | `messages` |

## Environment variables

```bash
WHATSAPP_PHONE_NUMBER_ID=
WHATSAPP_ACCESS_TOKEN=
WHATSAPP_VERIFY_TOKEN=
WHATSAPP_APP_SECRET=               # required in production
WHATSAPP_TEMPLATE_ALERT=stepay_alert
WHATSAPP_TEMPLATE_LANG=en
AUTH_URL=https://stepay.pro
WALLET_ENCRYPTION_KEY=             # encrypts server-side signing secrets
DATABASE_URL=
```

Apply `db/migrations/00029_whatsapp_bot.sql`, `00030_whatsapp_pin.sql`, and `00031_whatsapp_locks.sql`.

`WHATSAPP_APP_SECRET` is required in production. Unsigned or badly signed POSTs are rejected. Each Meta `messages[].id` is claimed in Postgres before any bot logic runs. A per-phone lock serializes rapid messages so a confirmed PIN cannot be replayed.

## Session state machine

Each WhatsApp number has a row in `whatsapp_bot_sessions` with flow, step, collected params, and an 8-minute expiry. `cancel` or `menu` clears the flow.

## PIN security

- 4–6 digit PIN, stored as a bcrypt hash on `users.whatsapp_pin_hash`
- 5 failed attempts lock the PIN for 15 minutes
- WhatsApp-created wallets store an encrypted signing secret (`wallet_secret_enc`) so the server can sign after PIN confirmation
- Existing browser-only wallets must enable cloud backup, then unlock once with the account password (`enable_sign` flow) before WhatsApp can sign

## Commands

| Command | What happens in WhatsApp |
|---|---|
| `start` | Unregistered users create a wallet (name, email OTP, PIN) and auto-claim pending transfers |
| `menu` / `hi` | Interactive menu |
| `balance` | Live USDC + XLM and ZMW value |
| `receive` | Pay link + Stellar address |
| `send 10 097…` | Confirm summary, PIN, then Stellar payment or claimable phone transfer |
| `buy 50` | Lenco collection prompt on the phone; USDC/XLM credits after payment |
| `cashout 20` | Quote ZMW, pick MTN/Airtel/Zamtel, PIN, payout |
| `swap` | Quote XLM ↔ USDC, PIN, execute |
| `request 10 097…` | Create a payment request link |
| `claim` | Claim pending phone transfers after PIN |
| `history` / `rates` | Recent activity and live rates |
| `pin` | Set or change the WhatsApp PIN |
| `cancel` | Abort the current flow |

## Local testing

```bash
npm test
npm run typecheck
npm run build
```

Simulate a signed webhook as described in the previous bot notes: POST JSON to `/api/hooks/whatsapp` with `X-Hub-Signature-256`. Duplicate `messages[].id` values are processed once.
