# Phase 15: internal testing

What was tested before anyone outside the team uses the system, and what is still waiting on something outside the code.

## Result of the automated run

| Check | Result |
| --- | --- |
| Backend suite (`yarn workspace @repo/backend test`) | **390 tests, 0 failures** (116 suites) |
| Web app type check and production build | Pass |
| Mobile app type check and lint | Pass |
| Web tests | 38 of 38 passed |
| Mobile tests | 6 of 6 passed |
| Web app in a browser (production build) | Sign-in screen renders and every asset loads; the one console message came from the browser pane's service-worker support, not from the app (`/sw.js` is served correctly) |
| Security configuration review | Done; findings and fixes are in [poc-readiness-report.md](poc-readiness-report.md) |

The suite starts the real API on a random port, uses freshly created users and organisations in the database from `DATABASE_URL`, and removes them afterwards. The audit log rows stay, by design (the table is insert-only).

## What each area is checked by

| Feature | Checked in |
| --- | --- |
| Sign-up, login, password reset, invites, roles and hierarchy | `organization.test.ts`, `guard.test.ts`, `mail.test.ts`, `emailTemplates.test.ts` |
| Row-level security between organisations | `rls.test.ts` |
| Chart of accounts | `accounts.test.ts` |
| Expense policies and the policy engine | `policies.test.ts`, `policyEngine.test.ts` |
| Expenses, states, confirmation and correction | `expenses.test.ts`, `expenseState.test.ts`, `confirmation.test.ts`, `replyParser.test.ts` |
| Approval routing, approve, reject, send back | `approvals.test.ts`, `approvalRouting.test.ts` |
| Receipt upload, reading and readability (Groq reader with a fake model) | `receipts.test.ts`, `receiptReadability.test.ts`, `groqExtractor.test.ts`, `ai-extractor.test.ts` |
| Common message pipeline and the queue worker | `pipeline.test.ts`, `worker.test.ts` |
| Encrypted receipts, retention, audit chain, duplicate checks, S3 storage | `phase14.test.ts`, `receiptCrypto.test.ts`, `migrateReceiptEncryption.test.ts`, `auditChain.test.ts`, `s3Storage.test.ts` |
| Slack channel | `slack.test.ts` |
| WhatsApp channel (signature, linking, queueing, media download, retries) | `whatsapp.test.ts` |
| Email channel (sender checks, automatic mail, attachments, polling, replies) | `email.test.ts` |
| Approval notices in WhatsApp and Slack | `notify.test.ts` |

## Found and fixed during this phase

- **Queue worker tests failed on a computer whose clock runs ahead of the database.** The queue stamps "run after" with the computer's clock but compares it with the database's `now()`, so a message created less than a second earlier was not yet due. The tests now mark messages as due a few seconds ago (`worker.test.ts`). The real worker polls every 2 seconds and is not affected. Keeping the computer's clock synchronised is still recommended.
- **Duplicate dev servers.** Several `tsx watch` stacks had been started against the same database. Run one backend at a time.
- **Production settings were missing from the hosting blueprint** (`NODE_ENV`, `RECEIPT_ENCRYPTION_KEY`, AI and channel variables). Added to `render.yaml` and `DEPLOY.md`.
- **No web screen for linking chat accounts.** Added to Settings (link code, linked accounts, unlink); the mobile app already had it.

## Waiting on something outside the code (not tested live)

| Item | Waiting for |
| --- | --- |
| WhatsApp sending and receiving with a real phone | Meta unlocking the business account: error 131031 (business profile incomplete, business not verified, no payment method). Message templates for notices outside the 24-hour window. |
| Email inbound against a real mailbox | The expenses mailbox, the Entra permissions `Mail.Read` and `Mail.ReadWrite` with admin consent, and `EMAIL_INBOX` in `.env`. |
| Slack against a real workspace | Slack app approval and the bot token and signing secret. |
| Mobile app on a real device and the store builds | Hosting and release work (not started). |
| Public HTTPS address for webhooks | Hosting. A temporary tunnel (ngrok) is used in development, and its address changes on each restart. |

## Decisions still needed from the company

See section 5 of [channel-integration-requirements.md](channel-integration-requirements.md): which channels go first, who owns the WhatsApp account, template wording, retention periods, how strictly to treat email that fails sender checks, and the AI vendor's data terms.
