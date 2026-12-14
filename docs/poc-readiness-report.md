# POC readiness report: Corporate Expense Tracker

Date: 2 December 2026. Branch: `corp-poc`. Prepared after Phase 15 internal testing.

## Summary

The proof of concept is **feature-complete in code and passes all automated checks**. What it cannot show yet is any chat or email channel working against a real account: WhatsApp, Slack and inbound email each need an external account or approval that is outside the code. Everything that can be tested without those accounts has been tested.

| Check | Result |
| --- | --- |
| Backend suite (real API, real database, fresh test organisations) | **390 of 390 passed** |
| Web tests, mobile tests | 38 of 38, 6 of 6 passed |
| Type checks (backend, web, mobile), mobile lint, web production build | Clean |
| Login screen in a browser (production build) | Renders; all assets load |
| Receipt reading by Groq (JPEG and PDF, made-up receipt) | Correct merchant, date, total, tax and payment method; an invalid GSTIN was flagged |

## A. Completed and verified

Verified by automated tests against the real API and database unless noted.

| Area | What works |
| --- | --- |
| Organisations and people | Sign-up, login, password reset, invites, roles (employee, manager, finance admin), reporting hierarchy, profile |
| Isolation | Each organisation sees only its own data (database row-level security tests); the corporate app is separate from the family app |
| Chart of accounts | Create, edit and retire accounts |
| Company policies | Deterministic rules (limits, required fields, categories) checked before approval |
| Expenses | Manual entry, receipt upload, states (draft, needs confirmation, submitted, approved, rejected, sent back, withdrawn), employee confirmation and correction |
| Approvals | Automatic approval inside policy, routing to the right manager, approve, reject, send back with a comment, email notice |
| Receipt reading | Groq reads photos and PDFs; unreadable images are flagged and nothing is invented; totals that do not add up are flagged; supplier GSTIN is shown |
| Receipt safety | Encrypted at rest (AES-256-GCM), file type checked from the bytes, retention job, duplicate detection by file hash and by GSTIN plus invoice number |
| Audit | Hash-chained audit log per organisation with a verify endpoint and read-only audit viewer (`/corp/audit`, mobile Audit Log screen); the log is insert-only |
| Reimbursements | Pending reimbursement queue for approved expenses, UTR/bank reference payout recording (`expense.reimbursed`), employee email & chat notifications, and audited payroll CSV export |
| Reports and GST | Role-scoped spend summary, 6-month trend, breakdowns by account/employee/violations, GST input-tax report, and audited CSV exports (`/corp/reports/*`, mobile Reports & GST screen) |
| Common pipeline | One queue and worker for all channels: identify the sender, read, apply policy, ask for confirmation, then submit. Nothing is submitted without the employee's yes |
| Linking screens | Web Settings and mobile Settings link, list and unlink WhatsApp, Slack and email accounts with a one-time code (15 minutes, once, only a hash stored) |
| Web and mobile apps | Web app (installable PWA) and Expo mobile app; a real Android phone read receipts from the gallery earlier in the project |

## B. Implemented and tested in code, needing external credentials or live verification

| Item | Done in code | Still needed before it is called working | Owner |
| --- | --- | --- | --- |
| **WhatsApp** | Signed Meta webhook, receipts and text, phone linking, replies, approval notices. Incoming webhooks verified through a tunnel; Meta's own deliveries reach the server | Meta lifts the lock on the business account: error **131031**. Meta lists three blockers: incomplete business profile (131000), business not verified (141010), no payment method (141006). Then a live round trip, and approved message templates for notices outside the 24-hour window | Business owner (Meta account) |
| **Slack** | Signed events, direct messages only, file download, replies, notices. Tested with simulated signed requests | A Slack app approved in the workspace, with `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET`; a live message | Workspace admin |
| **Inbound email** | Mailbox polling through Microsoft Graph, sender-authentication check, automatic-mail filter, attachments, link by code, replies. Tested against a simulated Graph | A mailbox (for example `expenses@company`), Graph permissions `Mail.Read` and `Mail.ReadWrite` with admin consent restricted to that mailbox, `EMAIL_INBOX` set; a live message | IT admin |
| **Outbound email** (invites, resets, approval notices) | Sent through Microsoft Graph | Entra credentials and `MAIL_SENDER`; until then the text is printed in the server log | IT admin |
| **Hosting** | `render.yaml` and `DEPLOY.md` (API on Render, web on Vercel) | A deployment with a public HTTPS address; set the listed variables. Webhooks use a temporary tunnel in development, and its address changes on restart | Developer and company |
| **Mobile store builds** | App runs in Expo | Store accounts, builds and release | Company |

Slack and email are marked "needs live verification" and not "working", because no real Slack workspace or mailbox has been connected.

## C. Not started

SMS channel, accounting-system integration, web UI for reports/audit viewer (implemented in mobile app and backend API).

## D. Security review

Reviewed this session: configuration files, middleware, secrets in the repository, upload handling, deployment settings.

**In place**
- Secrets are not in git (`.env` is ignored and was never committed; a scan of tracked files found only placeholders).
- Helmet headers, a CORS allow-list, rate limits on login and reset, passwords hashed with bcrypt (cost 12), JSON body limit, uploads verified by content.
- Webhooks check the provider's signature on the raw bytes; Slack also rejects old requests; retries never duplicate; unknown senders get one generic reply and nothing of theirs is stored.
- Row-level security between organisations; receipts encrypted; tamper-evident audit log.
- The development simulator is off unless `ENABLE_DEV_SIMULATOR=true`, and never in production.

**Fixed during this review**
- `render.yaml` did not set `NODE_ENV=production` or list `RECEIPT_ENCRYPTION_KEY`, the AI keys and the channel settings. Without the receipt key, files would have been stored unencrypted on the hosted service. All are now listed (as placeholders) and `DEPLOY.md` explains each.

**Needs action or a decision**
1. **Rotate exposed secrets.** The database password was exposed during this session and has been rotated and verified. The WhatsApp access token (visible in a screenshot) and the webhook verify token (printed in a log) should also be regenerated; the temporary access token expires within about a day, and a permanent system-user token is needed for real use.
2. **Sign-in lifetime.** Session tokens last 30 days. Consider a shorter life for a company deployment.
3. **CORS convenience rules.** Origins on private network addresses (`192.168.x.x`, `10.x.x.x`) and `*.devtunnels.ms` are accepted for development. Restrict these when going live.
4. **Email replies to forged senders.** A reply to an unknown sender could land with a third party if the address is forged. The sender-authentication check and the one-reply-per-day limit reduce this; decide whether to keep `EMAIL_REQUIRE_SENDER_AUTH=true` (recommended).
5. **Dependency audit.** Not run (the project uses Yarn 4, which this computer's global Yarn cannot audit). Run `yarn npm audit` where Yarn 4 is enabled.
6. **Local clock.** This computer's clock runs about a second ahead of the database and has never been synced. It does not affect the application, but synchronise it.

## E. Known limitations

- The AI vendor receives receipt images when a hosted model reads them; the company's data terms with the vendor are a decision still open (below).
- WhatsApp free-form messages only work inside 24 hours of the employee's last message; later notices need approved templates, and the email notice is the fallback.
- Email reads only the first usable attachment of a message.
- The mobile camera path uses the same upload as the gallery; a live camera photo was not sent to the AI during testing.
- Browser testing covered the sign-in screen only. Signed-in screens are covered by the API tests, not by browser automation.

## F. Decisions needed from the company

Which channels go first and for whom; who owns and pays for the WhatsApp account and hosting; wording and languages of WhatsApp templates; retention periods; strictness for email that fails sender checks; the AI vendor's data terms. Details: [channel-integration-requirements.md](channel-integration-requirements.md) section 5.

## G. Go-live checklist

1. Meta: complete Business Info, business verification and a payment method; confirm the account shows as able to send; create and approve templates.
2. Replace the temporary WhatsApp access token with a permanent one; regenerate the verify token and app secret if they were shared.
3. Deploy the API and web app; set every variable in `DEPLOY.md` (including `RECEIPT_ENCRYPTION_KEY`, with a backup of the key); point Meta and Slack at the public address.
4. Create the Slack app and the expenses mailbox with Graph permissions; set their variables.
5. Live round trip on each channel: link a phone, Slack account and email address, send a receipt, confirm, approve, and check the notices.
6. Restrict CORS to the real web address; shorten the session lifetime if desired; run a dependency audit.
7. Re-run the full suite on the deployed database copy before inviting employees.
