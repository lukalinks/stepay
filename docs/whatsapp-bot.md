# Stepay WhatsApp bot

The WhatsApp bot sits on the existing Meta WhatsApp Cloud API integration. Users message the Stepay WhatsApp number; Meta delivers events to this app; the bot replies in the 24-hour customer service window.

Stepay remains **non-custodial**. The bot can read balances, history, pay links, and rates, and it can create money requests. It never signs Stellar transactions, never loads private keys, and never cashes out on the user's behalf. Send and cash-out replies are deep links into the dashboard so the user can review and sign with their passkey/vault.

## Webhook URL

In [Meta Developer Console](https://developers.facebook.com/) → your app → WhatsApp → Configuration:

| Field | Value |
|---|---|
| Callback URL | `https://stepay.pro/api/hooks/whatsapp` |
| Verify token | same value as `WHATSAPP_VERIFY_TOKEN` |
| Webhook fields | `messages` |

Local/dev: use a tunnel (ngrok, Cloudflare Tunnel) and set the callback to `https://<tunnel>/api/hooks/whatsapp`.

GET verification is handled by the route. POST events must include `X-Hub-Signature-256` when `WHATSAPP_APP_SECRET` is set.

## Environment variables

```bash
WHATSAPP_PHONE_NUMBER_ID=          # Cloud API phone number id
WHATSAPP_ACCESS_TOKEN=             # permanent or system-user token
WHATSAPP_VERIFY_TOKEN=             # random string you also paste into Meta
WHATSAPP_APP_SECRET=               # App Secret; required in production
WHATSAPP_TEMPLATE_ALERT=stepay_alert
WHATSAPP_TEMPLATE_LANG=en
AUTH_URL=https://stepay.pro        # used for pay, claim, and dashboard links
```

Apply migration `db/migrations/00029_whatsapp_bot.sql` (or `npm run db:setup`) so inbound message ids can be deduplicated.

## Commands

Registered users (phone matches a Stepay account):

| Command | What it does |
|---|---|
| `menu` / `help` / `hi` / `hello` | Greeting + interactive menu |
| `balance` | Live USDC and XLM, with approximate ZMW |
| `history` / `activity` | Last 5 transactions |
| `receive` / `link` | Personal pay link and Stellar public key |
| `rates` | USDC/ZMW and XLM/ZMW buy/sell |
| `request 10 097xxxxxxx [note]` | Creates a money request and returns the pay link |
| `send 10 097xxxxxxx` | Deep link to `/dashboard/send` to review and sign |
| `cashout 20` | Deep link to `/dashboard/sell` to review and sign |

Unregistered numbers:

- If a pending phone transfer is waiting for that number, the bot replies with the amount and claim link.
- Otherwise it explains Stepay in one line and links to `https://stepay.pro`.

International WhatsApp numbers can message the bot. Outbound **template** notifications still use Zambian normalization, matching the existing notification path.

## Local testing

1. Copy `env.example` to `.env` and fill WhatsApp + `AUTH_URL` + `DATABASE_URL`.
2. `npm run db:setup` then `npm run dev`.
3. Unit tests (no Meta account required):

   ```bash
   npm test
   ```

4. Simulate a signed webhook (replace the secret and body):

   ```bash
   BODY='{"entry":[{"changes":[{"value":{"messages":[{"id":"wamid.test1","from":"260971234567","type":"text","text":{"body":"hi"}}]}}]}]}'
   SIG=$(node -e "const c=require('crypto'); console.log('sha256='+c.createHmac('sha256', process.env.WHATSAPP_APP_SECRET).update(process.argv[1]).digest('hex'))" "$BODY")
   curl -sS -X POST http://localhost:3000/api/hooks/whatsapp \
     -H "Content-Type: application/json" \
     -H "X-Hub-Signature-256: $SIG" \
     -d "$BODY"
   ```

   Meta retries deliveries. The same `messages[].id` is processed once.

5. Typecheck and production build:

   ```bash
   npm run typecheck
   npm run build
   ```

## Security notes

- Set `WHATSAPP_APP_SECRET` in production so unsigned POSTs are rejected.
- Replies never include wallet secrets, PINs, or access tokens.
- Logs record message ids and command types, not secrets.
- Duplicate Meta deliveries cannot create a second money request.
