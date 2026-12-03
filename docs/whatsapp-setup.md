# WhatsApp setup: getting the Meta credentials (Phase 11)

Status: **the WhatsApp webhook and adapter are built** (`apps/backend/src/channels/whatsapp.ts`, `routes/whatsappWebhook.ts`).
Follow Steps 7 and 8 to connect Meta to your running backend. The webhook path is `/webhooks/whatsapp`.
The employee-facing "Connect WhatsApp" flow, the audit of what is built and missing, and the PRD checklist are in `docs/whatsapp-channel-status.md`.
Meta changes its console menus often, so if a name below differs on screen, search Meta's current "WhatsApp Cloud API: Get started"
documentation for the same item. Never paste real values into this repository, into chat, or into screenshots. They go in the
backend `.env` only (it is git-ignored).

## Verified status (checked 2026-12-03)

What was actually tested, and how. "Simulated" means a signed request made by hand or by the test suite, not a real WhatsApp message.

| Check | Result | How |
|---|---|---|
| Backend answers on port 3001 | Yes | Local requests |
| `GET /webhooks/whatsapp` with the right token returns the challenge (200); a wrong token returns 403 | Yes, locally and through the ngrok address | Real requests |
| Unsigned or wrongly signed `POST` is refused (401) | Yes | Real requests |
| A correctly signed `POST` is accepted (200), a replay of the same message id is accepted but stored once, a stranger keeps no text | Yes | **Simulated** (signed with the app secret, fake number) |
| Linking with a one-time code, expiry, one person per number, cross-organisation isolation, receipts, policy, approvals | Covered by the backend test suite | **Simulated** (in-process) |
| Sending a template to a real phone | Accepted by Meta on 2026-12-02 (`hello_world`, test number); **delivery to the phone was not confirmed** | Real |
| Meta access token | **Expired 2026-12-02 05:00 PST (Graph error 190, subcode 463).** Nothing that calls Meta works until a new one is set | Real |
| Webhook subscription in Meta (callback URL, `messages` field) | **Not verified.** Reading it with the app secret returned "API access blocked" (code 200, subcode 5258005), and the user token is expired | Real |
| New token (2026-12-03) | Valid, right permissions and account, but a **temporary token that expires 2026-12-03 07:00 UTC** | Real |
| Sender number (Meta test number +1 555-191-7713) | CONNECTED, code verified, quality GREEN, limit 250/day | Real (Graph API) |
| Meta account health | **`can_send_message: BLOCKED`** for business-started messages. WABA: 141006 payment method error. Business: 141010 not business-verified, 131000 profile missing Legal Name, Country, Website. App: available | Real (Graph API `health_status`) |
| App secret in `.env` | Restored after the token change; Meta accepts it (checked 2026-12-03). Without it every real webhook gets 503 | Real |
| WhatsApp account has the app subscribed | Yes (`subscribed_apps` lists "Corporate Expense Tracker") | Real |
| Callback URL registered in Meta | Yes: `https://reemerge-stony-skating.ngrok-free.dev/webhooks/whatsapp`, active, `messages` subscribed (webhook version v27.0; the backend sends with v25.0, and both versions answer) | Real (read back from Meta) |
| **First real inbound WhatsApp message** (2026-12-03 06:23 UTC) | **Arrived, signed, accepted (200); the code linked a phone to Demo Manager.** Replies back to WhatsApp do not arrive: Meta first refused them (131005, fixed with a System User token), then accepted one and reported delivery failed with 131031 (Business Account locked), so the employee does not see the "Linked" reply or any confirmation text yet | **Real** |
| Meta dashboard "Test" event reaching the backend | **Not received.** The ngrok agent log, which records every connection, shows no connection from anyone but this machine. So either Test was not clicked, or Meta could not connect | Real |
| Client certificate (mutual TLS) option | Not expected to block delivery: Meta presents a certificate and the server may ignore it. Our backend does not check it and relies on the signature check instead. Not proven, because no Meta connection has been seen | Meta docs, not tested |
| Real WhatsApp round trip (phone sends, backend replies) | **Not done** | n/a |

### Meta error codes seen earlier

Check each against the live API response before acting. Meaning per Meta's error-code reference:

| Code | Meaning | What to do |
|---|---|---|
| 190 | Access token invalid or expired | Make a new token (Step 4). Current state of the token in `.env` |
| 131031 | WhatsApp Business Account locked or restricted | See Business Settings, Security Centre, and the account's quality and status. Do not keep resending |
| 131047 | More than 24 hours since the person last wrote | Send an approved template instead |
| 131000 | Generic failure. In the account health check it means the business profile lacks Legal Name, Country or Website | Fill them in Meta Business Suite, Settings, Business info |
| 141006 | Payment method error on the WhatsApp account. Blocks business-started conversations | Add a payment method (Meta Business, WhatsApp accounts, Payment settings). Needs your approval and budget owner |
| 141010 | The business has not passed business verification | Business Settings, Security Centre, Start verification |

These three are confirmed as currently active by `GET /<waba-id>?fields=health_status` (2026-12-03). Re-run it to see the current state:
`curl -H "Authorization: Bearer $TOKEN" "https://graph.facebook.com/v25.0/<waba-id>?fields=health_status"`

### Local development recipe (works today)

1. Start the backend: `corepack yarn workspace @repo/backend dev` (port 3001 from `.env`).
2. Start the tunnel: `ngrok http 3001`. The ngrok authtoken is already configured on this machine.
3. Check: `https://<ngrok-address>/webhooks/whatsapp` opened in a browser shows `{"message":"Verification failed"}`.
4. In Meta, WhatsApp, Configuration, Webhook, Edit: callback URL `https://<ngrok-address>/webhooks/whatsapp`, verify token from `.env`, **Verify and save**, then subscribe to **messages**.
5. A free ngrok address changes on every restart, so repeat step 4 each time, or reserve a domain.
6. On a USB-connected phone running the mobile app, forward the API port with `adb reverse tcp:3001 tcp:3001`.

## What you need at the end

| Variable in `.env` | What it is | Where it comes from |
|---|---|---|
| `WHATSAPP_ACCESS_TOKEN` | Token the backend uses to send replies and download media | Meta Business settings, system user |
| `WHATSAPP_PHONE_NUMBER_ID` | Id of the WhatsApp number (about 15 digits, not the phone number) | Meta app, WhatsApp, API Setup |
| `WHATSAPP_APP_SECRET` | Lets us check that a webhook really came from Meta | Meta app, Settings, Basic |
| `WHATSAPP_VERIFY_TOKEN` | A random value you choose, typed in both places | **Already generated** in your local `.env` |
| `WHATSAPP_GRAPH_VERSION` | API version, such as `v` plus a number and `.0` | Shown in the Meta app dashboard |

## Step 1: Meta accounts

1. Use a **Meta Business account** that belongs to the company, not a personal one (business.facebook.com). Ask who owns it before you start,
   because the owner is billed for conversations and controls access.
2. Sign in at developers.facebook.com with a Facebook account that is an admin of that business, and accept the developer terms.

## Step 2: Create the app

1. My Apps, **Create App**. Choose the **Business** type (wording may be "Other", then "Business").
2. Name it (for example "Corporate Expense Agent"), and attach the company's Business account.
3. On the app dashboard, **Add product**, **WhatsApp**, **Set up**. This creates a WhatsApp Business Account (WABA) with a free **test number**.

## Step 3: Try it with the free test number

On the app, **WhatsApp, API Setup**:

1. Note the **Phone number ID** and the **WhatsApp Business Account ID**. The phone number id is `WHATSAPP_PHONE_NUMBER_ID`.
2. Under "To", add up to five **recipient numbers** (your own phone and teammates) and confirm each with the code WhatsApp sends.
   The test number can only message these numbers.
3. The page shows a **temporary access token** that expires in about a day. It is fine for a first try. Do not use it long term.

## Step 4: Permanent access token

1. In Meta Business settings (business.facebook.com/settings), **Users, System users, Add**. Give it a name and the **Admin** role (or Employee, if
   you give it the asset below).
2. **Add assets**: select the app (full control) and the WhatsApp account.
3. **Generate token** for that app, set expiry to **Never** if offered, and tick the permissions
   `whatsapp_business_messaging` and `whatsapp_business_management`.
4. Copy the token once. It is shown only once. Put it in `.env` as `WHATSAPP_ACCESS_TOKEN`. Treat it like a password.

## Step 5: App secret

App dashboard, **Settings, Basic**, **App secret**, Show (Meta asks for your password). Copy it into `.env` as `WHATSAPP_APP_SECRET`.
If it is ever exposed, use Reset there, then update `.env`.

## Step 6: Verify token (already done)

`WHATSAPP_VERIFY_TOKEN` was generated for you and is in your local `.env`. You will paste the **same value** into Meta in Step 8.
To read it without printing the other secrets, run this in PowerShell:

```powershell
(Select-String -Path .env -Pattern '^WHATSAPP_VERIFY_TOKEN=').Line -replace '^WHATSAPP_VERIFY_TOKEN=',''
```

## Step 7: A public HTTPS address

Meta can only call a public **HTTPS** URL. It cannot reach `localhost`.
- **Development:** run a tunnel to your local backend, for example Cloudflare Tunnel or ngrok. Both give a temporary `https://` address.
  Free addresses change on restart, so you would update Meta's callback URL each time.
- **Production:** a hosted API with a fixed address. **Needs decision** (hosting).

The webhook is served at `https://<your-public-address>/webhooks/whatsapp` (same style as Slack's `/webhooks/slack`).
Quick check once the backend and tunnel are running: opening `https://<your-public-address>/webhooks/whatsapp` in a browser must show
`{"message":"Verification failed"}` (403). That proves Meta's request would reach the backend.

**Local tunnel with ngrok (free):** install it (`winget install ngrok.ngrok`), run `ngrok config add-authtoken <token from dashboard.ngrok.com>` once,
then keep this running next to the backend (the backend listens on the `PORT` in `.env`, 3001 by default):

```powershell
ngrok http 3001
```

Use the `https://....ngrok-free.app` address it prints. A free address changes each time ngrok restarts, so redo Step 8 then.

## Step 8: Register the webhook (after the adapter is built)

App dashboard, **WhatsApp, Configuration, Webhook, Edit**:
1. **Callback URL:** `https://<your-public-address>/webhooks/whatsapp`.
2. **Verify token:** the value of `WHATSAPP_VERIFY_TOKEN`.
3. Click **Verify and save**. Meta sends a GET with a challenge; the backend must answer it. This will only succeed once the webhook is running.
4. **Webhook fields, Manage:** subscribe to **messages**.

## Step 9: Going beyond the test number

- Add a **real phone number** (one not already used on a personal WhatsApp) under API Setup, **Add phone number**, and verify it by SMS or call.
- Complete **Business verification** in Business settings, Security centre. Meta controls how long it takes.
- **Message templates** (WhatsApp, Message templates): outside the 24 hours after an employee last wrote, WhatsApp only allows pre-approved templates.
  We need templates for "an expense needs your confirmation" and "your expense was approved or rejected". **Needs decision:** wording and languages.
- Add a **payment method** to the WhatsApp account so conversations can be billed. **Needs decision:** budget and owner.

## Step 10: Put the values in `.env`

Open `E:\corporate-expense-tracker\.env` in an editor and fill in the empty entries (the verify token is already there):

```
WHATSAPP_ACCESS_TOKEN=<token from step 4>
WHATSAPP_PHONE_NUMBER_ID=<id from step 3>
WHATSAPP_APP_SECRET=<secret from step 5>
WHATSAPP_GRAPH_VERSION=<version shown in the dashboard>
```

Replace each `<...>` with the real value. Do not leave the angle-bracket text in place, and do not share the file or its contents.
Then restart the backend. When all four are set, tell me and I will build and test the webhook against your test number.

## Security notes

- Every webhook is rejected unless its `X-Hub-Signature-256` matches the app secret. Unknown senders get one generic reply a day and nothing is stored.
- Employees link their number with a one-time code sent from that number (15 minutes, single use), already built in the common pipeline.
- Group chats are refused (recommended). Chat retention is a company decision.
- Rotate the access token and the app secret if anyone who had them leaves, or if either appears in a log or screenshot.

## Interactive messages and the send pause

Replies use WhatsApp reply buttons and lists (see [whatsapp-interactive-flow.md](whatsapp-interactive-flow.md)). If Meta reports error 131031 (account locked), sending to WhatsApp pauses for `WHATSAPP_PAUSE_MINUTES` (default 60) so the locked account is not hit repeatedly; the pause is rebuilt from the audit log after a restart. Message templates are not implemented, so outside the 24-hour window no WhatsApp message is attempted and the audit log records the notice as unavailable.
