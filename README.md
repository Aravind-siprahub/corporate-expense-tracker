# Corporate Expense Tracker

An expense system for companies. Employees submit expenses from the **web**, **Android/iPhone** or by **chat** (Slack today, WhatsApp and email planned). Receipts are read by AI, checked against company policies, and routed to the right manager for approval. Finance keeps a chart of accounts and a tamper-evident audit trail.

All amounts are in Indian Rupees (₹), stored as integers in paise. It does not connect to bank accounts.

> **Status: proof of concept** on the `corp-poc` branch. It was split from an earlier family expense app (Phase 1) and keeps its own database. The product requirements are in [docs/Corporate_Expense_Tracker_PRD.md](docs/Corporate_Expense_Tracker_PRD.md).

## What it does

- **Organisations and roles:** a company is an organisation. Roles are Employee, Manager and Finance Admin. Employees report to a manager (the approval hierarchy). Employees are invited by email with a one-time code. Every data row is scoped to one organisation, enforced in the database (row-level security) and tested.
- **Expenses:** submit manually or from a receipt, edit while a draft, submit, and withdraw. Totals and dates are validated.
- **Chart of accounts:** Finance maintains accounts and can import CSV or Excel (`.xlsx` and `.xls`) on mobile and web. Choose a worksheet if needed, review or change column mappings, and confirm after validation. The import accepts up to 500 accounts per file and saves every account in one transaction. A CSV sample is in `docs/sample-chart-of-accounts.csv`.
- **Policies:** configurable rules (for example limits and receipt requirements). A preview shows what a rule would do before it is switched on.
- **Approvals:** expenses go to the submitter's manager, who approves or rejects with a reason. Decisions are recorded in the audit log.
- **AI receipt reading:** a receipt photo or PDF is read for merchant, date, total, GSTIN and tax, and an account is suggested. Totals that do not add up are flagged. The employee confirms or corrects before submitting, and corrections feed an accuracy report. No data is invented: unreadable fields stay empty.
- **Receipt storage:** files are encrypted (AES-256-GCM) at rest, with key rotation and a migration for files stored before the key existed. Duplicate receipts are detected. Retention is configurable per organisation.
- **Audit log:** insert-only and hash-chained, with a verify endpoint to detect tampering.
- **Chat channels:** one common pipeline for every channel (see [Channels](#channels)).
- **Mobile app:** Expo app for Android and iOS, including receipt capture and linking a chat account.
- **Installable web app (PWA)** with an offline screen.

## Channels

Every channel is reduced to the same message shape and handled by one pipeline: identify the sender, read the message or receipt, apply policies, ask for confirmation, then submit. A channel adapter only verifies and normalises what the provider sends, downloads attachments and sends replies.

| Channel | Status |
| --- | --- |
| Development simulator (`POST /dev/simulate`) | Built. Off unless `ENABLE_DEV_SIMULATOR=true`, and never in production. |
| Slack | **Built (Phase 12).** Signed webhook at `POST /webhooks/slack`, direct messages only, retry-safe, receipt files, replies in the same DM. Needs `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET`; without them the webhook answers 503. |
| Email (inbound) | **Built (Phase 12), live verification pending a mailbox.** Reads unread mail from one mailbox through Microsoft Graph, refuses senders that fail SPF/DKIM/DMARC, ignores auto-replies and mailing lists, takes the first receipt attachment, and replies by email. Off until `EMAIL_INBOX` is set (see Email setup). Outbound email (invites, resets) already works. |
| WhatsApp | **Implemented (Phase 11), live verification pending.** Signed webhook at `/webhooks/whatsapp`, receipts (photo/PDF) and text, phone linking by one-time code, approval notices. The code is tested; sending is blocked until the Meta business account is unlocked (error 131031: business profile, business verification and payment method). See [docs/whatsapp-setup.md](docs/whatsapp-setup.md). |

Linking an account: the employee generates a one-time code in the app (Settings on the web and on the phone), then sends it from the account to link. Codes expire in 15 minutes, work once, and only a hash is stored. Unknown senders get one generic reply and nothing of theirs is kept.

Requirements and open decisions per channel: [docs/channel-integration-requirements.md](docs/channel-integration-requirements.md).

### Slack setup

1. Create a Slack app in your workspace (needs a workspace admin to approve).
2. Bot scopes: `im:history`, `files:read`, `chat:write`. Subscribe to the `message.im` event.
3. Set the Events request URL to `<your public address>/webhooks/slack`. Slack sends a one-time challenge, which the API answers once the signing secret is set.
4. Put the Bot User OAuth Token in `SLACK_BOT_TOKEN` and the Signing Secret in `SLACK_SIGNING_SECRET`, then restart the API.

### Email setup

1. Use the same Entra app registration that sends invites. Add the Microsoft Graph **application** permissions `Mail.Read` and `Mail.ReadWrite`, and grant admin consent.
2. Restrict the app to the one expenses mailbox with an Exchange Online application access policy, so it cannot read anyone else's mail.
3. In `.env` set `EMAIL_INBOX` to that mailbox (for example `expenses@yourcompany.com`). Optional: `EMAIL_POLL_SECONDS` (default 60, minimum 15) and `EMAIL_REQUIRE_SENDER_AUTH` (default `true`: mail that did not pass SPF, DKIM or DMARC is refused; `false` only logs it).
4. Restart the API. The log shows `[email] reading <mailbox> every 60s`. Without `EMAIL_INBOX` the log says inbound email is off and nothing else changes.

An employee links their address by emailing the one-time code (as the subject or the first line) from that address, then mails receipts as attachments (JPEG, PNG, WebP or PDF, 10 MB at most; the first usable attachment is taken).

## Tech stack

| Part | Technology |
| --- | --- |
| Web app | Vite 7, React 19, React Router 7, Tailwind CSS, TanStack Query |
| Mobile app (Android and iOS) | React Native with Expo, NativeWind, React Navigation |
| API | Node.js, Express, Zod validation |
| Database | PostgreSQL with Prisma and row-level security |
| AI | Groq (default) or Anthropic for receipt reading; a fake provider for tests |
| Storage | Local disk or S3-compatible bucket, encrypted |
| Email | Microsoft Entra (Microsoft Graph) from a no-reply mailbox |
| Monorepo | Yarn 4 workspaces and Turborepo, TypeScript throughout |

## Project structure

```
.
├── apps/
│   ├── backend/     Express API: routes, channels, pipeline, policies, approvals, audit
│   ├── web-vite/    Web app (Vite + React), also wrapped by Capacitor for Android
│   └── mobile/      Expo mobile app
├── packages/
│   ├── db/          Prisma schema, migrations and client
│   ├── validators/  Shared Zod schemas
│   └── ...          Shared types, ESLint, Tailwind and TypeScript configs
├── docs/            PRDs, channel requirements, WhatsApp setup, QA test cases
└── .env.example     Template for the environment file
```

## Getting started

### Prerequisites

- **Node.js 22 or newer**
- **Corepack** (ships with Node). Run `corepack enable` once. This project uses Yarn 4.
- A **PostgreSQL** database dedicated to this project (the API refuses to start against a database that looks like the family app's; see `FORBIDDEN_DB_HOSTS` and `CORPORATE_DB_MARKER` in `.env.example`).
- For the mobile app: the **Expo Go** app on your phone, or an emulator.

> **Windows tip:** if you also have the old Yarn 1 installed globally, put `corepack` in front of every command (for example `corepack yarn install`).

### 1. Install dependencies

```bash
corepack yarn install
```

This also generates the Prisma client.

### 2. Configure the environment

```bash
cp .env.example .env
```

At minimum you need `DATABASE_URL`, `DATABASE_URL_UNPOOLED` and a long random `JWT_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
```

`.env` is ignored by git. Never commit real secrets, and never put placeholder values in the channel variables: leave them empty until you have real ones.

### 3. Create the database tables

```bash
corepack yarn workspace @repo/db db:migrate:prod
```

### 4. Run the apps

```bash
# API  ->  http://localhost:3001
corepack yarn workspace @repo/backend dev

# Web app  ->  http://localhost:5173
corepack yarn workspace @repo/web-vite dev

# Mobile app (scan the QR code with Expo Go)
corepack yarn workspace @repo/mobile start
```

`corepack yarn dev` starts the API and web app together. There is no self-service sign-up for companies: an organisation is created directly in the database, with its first user as Finance Admin. After that, employees are invited from the app.

### Running the mobile app on a real phone

Put your computer's local network address in `apps/mobile/.env.local`:

```
EXPO_PUBLIC_API_URL=http://192.168.1.5:3001
```

The phone and computer must be on the same Wi-Fi.

## Environment variables

See `.env.example` for the full, commented template. The main groups:

| Variables | Purpose |
| --- | --- |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `DB_POOL_SIZE` | Database (pooled for the API, direct for migrations) |
| `JWT_SECRET` | Signs login tokens. The API refuses to start without it. |
| `CORS_ORIGINS`, `WEB_URL`, `PORT`, `TRUST_PROXY` | Web origins, link base for emails, port, proxy setting |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `MAIL_SENDER`, `MAIL_FROM_NAME` | Outbound email through Microsoft Graph. If empty, emails are printed in the API log. |
| `AI_PROVIDER`, `GROQ_API_KEY`, `GROQ_MODEL`, `ANTHROPIC_API_KEY`, `AI_MODEL` | Receipt reading |
| `STORAGE_DRIVER`, `S3_*` | Where receipt files are stored |
| `RECEIPT_ENCRYPTION_KEY`, `RECEIPT_ENCRYPTION_KEY_ID`, `..._PREVIOUS`, `..._PREVIOUS_ID` | Receipt encryption and key rotation. Back the key up: without it stored receipts cannot be read. |
| `RETENTION_JOB_ENABLED` | Runs the retention job that deletes expired receipts |
| `ENABLE_DEV_SIMULATOR` | Development chat simulator (never in production) |
| `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET` | Slack channel |
| `WHATSAPP_*` | WhatsApp channel (pending; see the setup guide) |

## API overview

All routes except register, login and password reset need an `Authorization: Bearer <token>` header. Business routes are under `/corp`.

| Area | Routes |
| --- | --- |
| Organisation | `GET/PATCH /corp/organization`, `GET/PUT /corp/organization/retention`, `GET /corp/audit/verify` |
| People | `GET /corp/employees`, `POST /corp/employees/invite`, `GET/DELETE /corp/invites`, `POST /corp/invites/accept`, `PATCH/DELETE /corp/employees/:id` |
| Expenses | `GET/POST /corp/expenses`, `POST /corp/expenses/from-receipt`, `GET/PATCH/DELETE /corp/expenses/:id`, `POST /corp/expenses/:id/submit`, `POST /corp/expenses/:id/withdraw` |
| Accounts | `GET/POST /corp/accounts`, `PATCH/DELETE /corp/accounts/:id`, `POST /corp/accounts/import` |
| Policies | `GET/POST /corp/policies`, `PATCH/DELETE /corp/policies/:id`, `POST /corp/policies/preview` |
| Approvals | `GET /corp/approvals`, `POST /corp/approvals/:expenseId/decision` |
| Receipts | `POST /corp/receipts`, `GET /corp/receipts/:id/file`, `POST /corp/receipts/:id/extract`, `GET /corp/receipts/:id/extraction`, `GET /corp/ai/accuracy` |
| Channels | `GET /corp/channels`, `POST /corp/channels/link-code`, `DELETE /corp/channels/:id`, `POST /webhooks/slack`, `POST /dev/simulate` (simulator only) |

## Security notes

- Passwords are hashed with bcrypt; reset codes are hashed, single-use, expire and lock after repeated wrong tries. Login routes are rate limited.
- Data is separated per organisation by database row-level security, with tests.
- Receipts are encrypted at rest. Receipt images leave the company's systems when a hosted AI model reads them; confirm the vendor's data terms before production.
- The audit log cannot be edited and is hash-chained; `GET /corp/audit/verify` checks it.
- Webhooks verify the provider's signature on the exact request body and refuse old timestamps. Retries cannot create duplicate expenses.
- The mobile app keeps its login token in secure storage; the web app in local storage.

## Installing the web app (PWA)

Where the browser allows it, an **Install** banner appears, and **Settings → Install app** has a button. On iPhone use Safari → Share → Add to Home Screen. The service worker (`apps/web-vite/public/sw.js`) caches only static files and never API calls or pages. It runs only in production builds and needs HTTPS (or `localhost`).

## Deploying

Vercel or similar for the web app, Render for the API, and a PostgreSQL database. See [DEPLOY.md](DEPLOY.md) and [render.yaml](render.yaml). Webhook channels need the API to have a public HTTPS address.

## Useful commands

| Command | What it does |
| --- | --- |
| `corepack yarn build` | Build the API and web app |
| `corepack yarn format` | Format the code with Prettier |
| `corepack yarn workspace @repo/backend test` | Run the API tests (they create and delete their own users and organisations in the database from `.env`) |
| `corepack yarn workspace @repo/web-vite test` | Run the web service worker tests |
| `corepack yarn workspace @repo/db db:migrate:prod` | Apply the database migrations |
| `corepack yarn workspace @repo/db db:studio` | Browse the database in Prisma Studio |
| `corepack yarn clean` | Remove build output and `node_modules` |

## Troubleshooting

- **"JWT_SECRET is not set":** add a long random value to `.env` and restart the API.
- **Prisma "operation not permitted" while generating:** the API is running and holds the Prisma engine file. Stop it, run the command again, then restart.
- **Port 5173 or 3001 already in use:** stop the other process, or use another port.
- **The phone cannot reach the API:** set `EXPO_PUBLIC_API_URL` to your computer's network address and allow the API through the firewall.
- **Slack says the request URL failed:** the API must be reachable over public HTTPS and `SLACK_SIGNING_SECRET` must be set (without it the webhook answers 503).
- **Invite email never arrives:** check Spam and the API log; every send logs whether the mail server accepted it.

## Roadmap

| Phase | Item | Status |
| --- | --- | --- |
| 1 to 10 | Isolation, organisations and roles, expenses, chart of accounts, policies, approvals, AI extraction, confirmation | Done |
| 11 | WhatsApp | Implemented; live verification pending (Meta business account locked, error 131031). Message templates still needed for notices outside the 24-hour window |
| 12 | Slack | Done |
| 12 | Email inbound | Implemented and tested with a simulated mailbox; live verification pending a mailbox and Entra permissions |
| 13 | Common processing pipeline | Done |
| 14 | Encrypted receipts, retention, audit chain, duplicate checks | Done |
| 15 | Internal testing | In progress (see [docs/phase-15-internal-testing.md](docs/phase-15-internal-testing.md)) |
| Later | Hosting and release (store builds), data export, reports | Not started |
