# Meta app: publishing sheet (prepared 2026-12-03, nothing published)

Everything below is for **App Dashboard, Settings, Basic** unless noted. Nothing has been entered in Meta and the app has not been switched to Live.

## Public pages (built, in the web app)

| Setting | Path | Status |
|---|---|---|
| Privacy Policy URL | `/privacy` | Built, opens without login, checked on desktop and phone width |
| User data deletion (instructions URL) | `/data-deletion` | Built, same checks |

Full address = the **public HTTPS address of the web app** plus the path, for example `https://<web-app-domain>/privacy`.
**There is no public address for the web app yet.** It runs locally. The ngrok address in use points at the backend only, which does not serve these pages. Options:

1. **Deploy the web app** (the repo is set up for Vercel; see `DEPLOY.md`). Gives a stable HTTPS address. Recommended, because Meta's reviewers and crawlers must be able to open the pages at any time.
2. A second ngrok tunnel to the local web server. Temporary, and ngrok's free plan may show a warning page that a crawler cannot pass. Not recommended for review.

Before the pages are published, set these two values in the web build (they are shown in the policy and on the deletion page):
`VITE_LEGAL_COMPANY_NAME` and `VITE_LEGAL_CONTACT_EMAIL` (Vercel project settings, or `apps/web-vite/.env.local`).
Until they are set, the pages show bracketed placeholders.

## Values to enter

| Field | Value |
|---|---|
| App name | **Corporate Expense Tracker** (read back from Meta on 2026-12-03, app id 1561254682475275) |
| App icon (1024 x 1024) | `docs/assets/meta-app-icon-1024.png` (see note below) |
| Privacy Policy URL | `https://<web-app-domain>/privacy` |
| User data deletion | Data deletion instructions URL: `https://<web-app-domain>/data-deletion` |
| Category | **Business and Pages** (alternative: Utility & Productivity). Meta's page does not name a category for WhatsApp or expense tools; this is the closest description |
| Contact email | The mailbox you set in `VITE_LEGAL_CONTACT_EMAIL` |
| App domains | The web app's domain (no `https://`) |
| Terms of Service URL | Optional. None built |

**Icon note.** The existing logos are 512 x 512 or smaller with a transparent background. Meta's docs ask for 1024 x 1024 (the Messenger page accepts 512 to 1024). The file above is the 512 logo enlarged to 1024 on a white background, so it is slightly soft. If the company has the original artwork, export it at 1024 x 1024 instead.

## What the pages say, and where each statement comes from

Every statement was checked against the code. Not stated, because the code does not do it: bank account storage (the encryption helper exists but nothing uses it), analytics, advertising, WhatsApp message templates.

| Statement | Source |
|---|---|
| Retention is set by the company; 30 to 3650 days; nothing removed if unset; receipt files only after the expense is finished; records and the activity log stay | `apps/backend/src/retention.ts` |
| Receipt files encrypted with AES-256-GCM; key required in production | `receiptCrypto.ts`, `.env.example` |
| AI provider is Groq or Anthropic by configuration; receipt image or text plus the company's category list and time zone are sent | `ai/extractor.ts`, `.env.example` |
| Strangers: no content kept, hash and last four characters only, one generic reply a day | `channels/ingest.ts` |
| Link by one-time code, valid 15 minutes | `channels/linking.ts` |
| Employee can unlink a chat account; delete an unsubmitted draft; submitted expenses are withdrawn, not erased | `routes/corp/channels.ts`, `routes/corp/expenses.ts` |
| No analytics or advertising code in the web or mobile app | search of `apps/web-vite` and `apps/mobile` |
| Sign-in token lasts 30 days; kept in browser storage on the web, secure storage on the phone | `lib.ts`, `_lib/api.ts` |

**Not built, so the deletion page describes a manual process:** there is no self-service account or data erasure. The page tells people to email the contact address and promises a reply confirming what was removed and kept. **The company must be ready to do that work and send that reply.** Finance admins can deactivate people, and retention can remove files and chat text, but nothing deletes expenses, users or the activity log.

## Pending management confirmation (blocks publishing)

- Legal company name (for `VITE_LEGAL_COMPANY_NAME`) and a monitored privacy mailbox (for `VITE_LEGAL_CONTACT_EMAIL`). Until both are set the pages show bracketed placeholders, and a Vercel build refuses to run.
- Agreement that the company will handle deletion requests by email, as the deletion page promises.
- Which free place will host the two pages (the company website, or Cloudflare Pages). See `docs/deployment-plan.md`.

## Remaining requirements before switching to Live

Items marked (Meta) come from Meta's published docs; the rest are from our own checks.

- [ ] Public web address for the two pages (above)
- [ ] Company legal name and contact email set in the web build
- [ ] Icon, privacy URL, deletion URL and category entered in Settings, Basic
- [ ] Data Protection Officer contact if the company does business in the EU (Meta)
- [ ] You decide to switch the app to Live (top of the dashboard). Not done
- [ ] After Live: confirm that Meta's dashboard **Test** webhook, then a real message, reach the backend
- [ ] Separate from publishing, still blocking messages the business starts: payment method (141006), business verification (141010), business profile Legal Name, Country, Website (131000)
- [ ] A permanent access token (the current one is temporary)
- [ ] A production backend address (the ngrok address is for development)
- [ ] A production sender number (the test number only reaches people on its recipient list)
- [ ] Approved message templates, if the service must start conversations outside the 24-hour window. The adapter currently sends plain text only

## Sources
- WhatsApp use case, publishing assets: https://developers.facebook.com/documentation/development/create-an-app/whatsapp-use-case.md
- Privacy policy expectations: https://developers.facebook.com/documentation/development/terms-and-policies/privacy-policy
- Data deletion request callback: https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback/
- App categories: https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/app-categories
- App Review submission guide (icon): https://developers.facebook.com/documentation/resp-plat-initiatives/individual-processes/app-review/submission-guide
