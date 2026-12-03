# Deployment plan: Corporate Expense Tracker (prepared 2026-12-03, nothing deployed)

Status: **a plan for approval.** No service has been created, no payment method added, no production setting changed.

## Zero-cost path for internal POC testing (decided 2026-12-03: no paid hosting yet)

Keep the **local backend and the free ngrok address** for WhatsApp testing. Nothing below needs a purchase.

| Need | Zero-cost answer | Terms check |
|---|---|---|
| Public HTTPS address for Meta's webhook | The existing ngrok dev domain `reemerge-stony-skating.ngrok-free.dev` pointing at the local backend (port 3001) | ngrok Free: 1 dev domain, 20,000 requests and 1 GB a month. Its browser warning page does not affect webhooks, which are not browser traffic |
| The computer must stay on | The backend, the ngrok agent and the database connection run on this machine, so testing only works while they run | n/a |
| Web app and mobile app for the demo | Run locally (`vite`, Expo) as now. The phone reaches the backend with `adb reverse tcp:3001 tcp:3001` | n/a |
| Privacy policy and data-deletion pages (only needed when the Meta app goes Live) | See below | See below |
| Database and receipt files | Local disk for receipts and the existing database; fine for a POC with test data only | Not for real employee data |

### Where the two public pages can live for free
Meta only needs two reachable HTTPS addresses at publishing time, not the whole app. In order of preference:

1. **The company's existing website.** Add two pages and paste in the text. Zero cost and the company's own domain. **Needs from you:** what the site runs on (WordPress, Wix, a static host, ...) and who edits it. Once the legal name and contact email are confirmed, the finished text can be exported as plain HTML.
2. **Cloudflare Pages, free plan.** Static hosting with unlimited bandwidth and 500 builds a month. Community answers say commercial use is allowed, but the plan page describes Free as for personal or hobby projects, and I did not read the current terms text. Check them first.
3. Not recommended: **Vercel Hobby** (terms limit it to personal, non-commercial use); **GitHub Pages** (private repositories need a paid plan, a public repository would expose the code, and its terms exclude commercial sites).

The local ngrok address is not a good home for these pages: its free browser warning page may stop Meta's reviewers from opening them, and they would disappear whenever this machine is off.

### Simplest route to real WhatsApp testing, no purchase
1. **Meta dashboard Test:** WhatsApp, Configuration, Webhook fields, `messages` row, click **Test**. Expected: a POST appears in the ngrok inspector (`http://127.0.0.1:4040`). A 200 from the backend means the delivery and the signature check both worked. A 401 would mean Meta reached us but the app secret in `.env` does not match the app's. Either way Meta can reach us; no request at all means it cannot, or Test was not clicked. Meta's docs say `messages` test events work in both Development and Live mode.
2. **Add the recipient:** API Setup, "To", Manage phone number list: add +91 7418694378 and enter the code.
3. **Send a real message** from 7418694378 to the test number +1 555-191-7713. If the backend receives it, the whole flow can be tested in Development mode at no cost: linking, receipt, AI reading, confirmation, policy check, approval.
4. **Only if step 3 never arrives** (Meta's docs say some webhooks are not sent in Development mode): the app has to go Live, which needs the two public pages, the icon and a category. Use option 1 or 2 above, with the legal name and email confirmed by management.
5. Business-started messages (an approval notice outside the 24-hour reply window) stay blocked until the payment method, business verification and business profile are fixed. Replies inside the 24-hour window after you message the test number should still work. This is not yet proven.

## Separation from the Family Expense Tracker

This repository (`Aravind-siprahub/corporate-expense-tracker`, branch `corp-poc`) is separate from the family project. The deployment names are different (`corporate-expense-tracker-api` on Render). Create **new** Vercel and Render projects for it; do not reuse or edit the family ones. Nothing in this repo is linked to an existing Vercel project (no `.vercel` folder).

## What gets deployed where

| Part | Where | Notes |
|---|---|---|
| Web app (including `/privacy` and `/data-deletion`) | New Vercel project, root directory `apps/web-vite` | `vercel.json` already rewrites every path to the app, so both pages open without a login |
| API, WhatsApp webhook, worker | New Render web service from `render.yaml` | One process runs the API, the message worker and the retention job |
| Database | A **new, separate** Postgres | DEPLOY.md names Neon. The current local `.env` points at a different host holding test data. Do not deploy against it |
| Receipt files | Private S3-compatible bucket (Cloudflare R2 suggested) | **Gap in the earlier plan, now fixed in `render.yaml`:** Render's disk is wiped on every deploy and restart, and the default storage is local disk |
| Webhook address | The Render address replaces the ngrok address in Meta | Meta, WhatsApp, Configuration, Webhook |

## Estimated monthly cost

Prices were read from each vendor's pages on 2026-12-03 and change. "Not checked" means I did not verify it.

| Item | Cost | Why |
|---|---|---|
| Vercel | Hobby $0, but Vercel's terms limit Hobby to personal, non-commercial use. **A company service should use Pro: $20 per month per deploying seat** (includes one seat and $20 of usage). Viewer seats are free | Vercel pricing and terms |
| Render API | Free $0 but it **sleeps after 15 minutes idle and takes about a minute to wake**, and may restart at any time. Always-on starts at **$7 per month** (0.5 CPU, 512 MB) | Render pricing page |
| Receipt storage (R2) | Free up to 10 GB, 1M writes and 10M reads a month, then $0.015 per GB-month. Egress free | Cloudflare R2 pricing |
| Database | DEPLOY.md assumes Neon's free plan. **Not checked** | n/a |
| AI receipt reading | Groq or Anthropic, pay per use. **Not checked** | n/a |
| WhatsApp conversations | Meta bills per conversation once a payment method is added. **Not checked**; Meta requires the payment method before it will deliver business-started messages (error 141006) | Meta |
| Domain name | Optional, about the cost of a domain. **Not checked** | n/a |

**Minimum sensible total: about $27 a month** (Vercel Pro $20 + Render always-on $7), plus the database, AI and WhatsApp usage above. The free path ($0 for Vercel Hobby and Render free) is fine for a demo but not recommended for real company use.

**Why not Render free for WhatsApp:** the worker that processes messages lives in the API process, so a sleeping API processes nothing, and Meta's webhook would hit a service that needs about a minute to wake. How long Meta keeps retrying a failed delivery was not checked.

## Environment variables

### Vercel (web build). The build fails on Vercel if any of the first three is missing, and if the API address is not https
| Variable | Value |
|---|---|
| `VITE_API_URL` | The Render address, `https://<service>.onrender.com`, no trailing slash |
| `VITE_LEGAL_COMPANY_NAME` | **Needs your confirmation** (legal name, as on the registration certificate) |
| `VITE_LEGAL_CONTACT_EMAIL` | **Needs your confirmation** (a monitored mailbox) |
| `ENABLE_EXPERIMENTAL_COREPACK` | `1`, only if the install step cannot find Yarn 4 |

### Render (API). Typed in the dashboard; never committed
| Variable | Value / source |
|---|---|
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | The new database (pooled and direct strings) |
| `JWT_SECRET` | Generated by Render |
| `PAYMENT_ENCRYPTION_KEY` | New 32-byte base64 key. Back it up |
| `RECEIPT_ENCRYPTION_KEY` | A different new 32-byte base64 key. **Required: the server will not start in production without it.** Back it up; losing it makes stored receipts unreadable |
| `STORAGE_DRIVER` | `s3` (already set in `render.yaml`) |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | From the private bucket |
| `WEB_URL`, `CORS_ORIGINS` | The Vercel address (exactly, no trailing slash) |
| `AI_PROVIDER`, `GROQ_API_KEY` (or the Anthropic key) | The AI account |
| `WHATSAPP_ACCESS_TOKEN` | A **permanent** System User token. The current one is temporary |
| `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_GRAPH_VERSION` | Same Meta app. Consider a new verify token for production |
| `RETENTION_JOB_ENABLED` | `true` to remove receipt files and chat text after the periods the company sets in Settings. Left off by default |
| `ENTRA_*`, `MAIL_SENDER`, `EMAIL_INBOX`, `SLACK_*` | Optional channels, each off until set |
| `NODE_ENV`, `TRUST_PROXY`, `NODE_VERSION` | Already set in `render.yaml` |

## Security considerations

- **Secrets** go only into the Vercel and Render dashboards. Make new production secrets; do not reuse the local ones.
- **Separate production database.** The local one holds test data and is shared with the automated tests.
- **Encryption keys:** back up `RECEIPT_ENCRYPTION_KEY` and `PAYMENT_ENCRYPTION_KEY` in a password manager. If lost, files cannot be recovered.
- **CORS:** `CORS_ORIGINS` must be the exact web address. The code also accepts local-network and `localhost` origins; these do no harm in production but are broader than necessary.
- **Content-Security-Policy in `apps/web-vite/vercel.json`** allows connections to any `https:` address and to `localhost:3001`. Once the API address is known, narrowing it to that address and removing `localhost` is a cheap hardening. Not changed yet, because the address is not known.
- **Sign-in token** lasts 30 days and sits in browser storage on the web, so any script injection on the site could read it. The strict CSP is the main protection.
- **Webhook:** every WhatsApp delivery must carry a valid Meta signature, so it is safe to expose publicly. Replace the ngrok callback with the Render address in Meta only after the API is live.
- **AI provider** receives receipt images (stated in the privacy policy).
- **Simulator** is forced off when `NODE_ENV=production`.
- **Backups:** the database host's backup plan has not been reviewed.

## Missing backend hosting requirements

1. Private receipt bucket plus its five `S3_*` values (not in the earlier plan).
2. A new production database.
3. Production secrets, including the two encryption keys.
4. A paid always-on Render instance if WhatsApp is used for real.
5. A permanent WhatsApp token and, for production, a real sender number.
6. **The work has to be pushed to GitHub first.** Vercel and Render deploy from `origin/corp-poc`. Everything built in this session is uncommitted, including the privacy and deletion pages. Committing and pushing needs your approval.
7. A stable domain is recommended, because Meta's app domain, privacy URL and webhook all point at it.

## Order of work after you approve

1. You confirm the legal name and contact email.
2. Commit and push (needs your OK).
3. Create the database and the bucket; fill the Render variables; deploy the API; open its address and expect `{"ok":true,"service":"corporate-expense-tracker-api"}`.
4. Create the Vercel project with the variables above; deploy; open `/privacy` and `/data-deletion` while logged out.
5. Put the Vercel address into Render's `WEB_URL` and `CORS_ORIGINS`; redeploy the API.
6. Enter the settings from `docs/meta-publishing.md` in Meta and change the webhook callback to the Render address. You decide when to switch the app to Live.
7. Run the real WhatsApp tests.
