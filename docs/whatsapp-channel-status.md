# WhatsApp channel: audit, status and acceptance (2026-12-03)

Scope: connect WhatsApp as an expense submission channel inside the existing web and mobile apps, reusing the common pipeline.
Sources: `docs/Corporate-Expense-Tracker-PRD.docx` (short summary, status table says WhatsApp "Not started", now out of date), `docs/Corporate_Expense_Tracker_PRD.md` (FR-WA-1 to FR-WA-9, workflows W3, W4, W6), and the code.

**Headline: the pipeline is built and passes its automated tests. On 2026-12-03 at 06:23 UTC the first REAL WhatsApp message reached it: the phone's "Open WhatsApp" button sent the link message to the Meta test number, Meta delivered a signed webhook (user agent `facebookexternalua`, answered 200), the code was matched, and the number ending 4378 was linked to the Demo Manager account. Replies from the service back to WhatsApp are NOT being delivered: first Meta refused them (131005, fixed by a System User token), and now Meta accepts them but reports delivery `failed` with 131031 (Business Account locked).** Everything else below is simulated unless it says "real".

## 1. Existing implementation audit

| Phase | State before this session | Where |
|---|---|---|
| Adapter: signature check, payload normalising, secure media download, send | Complete | `channels/whatsapp.ts` |
| Webhook routes: verify GET, signed POST, raw body, 503 without a secret, retries answered 5xx | Complete | `routes/whatsappWebhook.ts` |
| Common pipeline: stranger handling, dedupe by message id, queue, worker retries | Complete | `channels/ingest.ts`, `pipeline/worker.ts` |
| Linking: one-time code (hashed, 15 minutes, single use, per channel), unlink | Complete. Reverse of PRD FR-WA-9: the code is made in the app and **sent from** WhatsApp, which proves the employee holds the number | `channels/linking.ts`, `routes/corp/channels.ts` |
| Receipts: JPEG, PNG, WebP, PDF; size and content checks; encrypted storage | Complete | `receiptService.ts`, `storage.ts` |
| PDFs | Pages are drawn to images and read by the vision model, so digital and scanned PDFs take the same path. Embedded text is not extracted separately | `ai/receiptImages.ts` |
| AI extraction (Groq or Anthropic): merchant, date, amount, GST split, GSTIN, invoice number, confidences, suggested account, injection flag | Complete | `ai/extractor.ts` |
| Employee confirmation in chat: YES, NO, field corrections (amount, merchant, purpose, date, account, paid by), status, help | Complete, with correction tracking | `pipeline/process.ts`, `replyParser.ts` |
| Company rules (limits, receipt, GST, thresholds; block, warn, review) | Complete, same code as the web app | `policyService.ts` |
| Routing and approvals (manager, finance, reject with reason, clarification), automatic approval off unless configured | Complete | `approvalService.ts` |
| Chat notices to the employee and approver | Complete as plain text; failures fall back to email | `channels/notify.ts` |
| Dashboards show channel, receipt, corrections, rules, status, history | Complete (web and mobile expense detail) | `expenses/[id]/page.tsx`, `ExpenseDetailScreen.tsx` |
| Connected channels UI | Partial: a code list and unlink only. No WhatsApp status, no company number, no Open WhatsApp button, no automatic update | web `settings/page.tsx`, mobile `SettingsScreen.tsx` |
| Meta connectivity | **Blocked** (see section 8) | n/a |

## 2. Missing features implemented in this session

1. **Company number and "Open WhatsApp" link.** The server reads the display number of the WhatsApp phone number from Meta (or `WHATSAPP_BUSINESS_NUMBER`), caches it, and returns `{number, url, message}` with the link code. Public data only; no credential reaches an app. (`channels/whatsappNumber.ts`, `routes/corp/channels.ts`)
2. **Linking from the typed message.** The prefilled message is "Link my Expense Tracker account: ABCD-2345". The code is found inside the sentence, at most 3 candidates are tried, and each must match a live, unused code for that channel. (`channels/linking.ts`)
3. **WhatsApp card in Settings, web and mobile.** Connected or Not connected, masked number, Connect WhatsApp, one-time code with Copy, Open WhatsApp, steps, expiry, automatic update when the link completes, Disconnect with confirmation, error and expired states.
4. **"details" command.** Shows the waiting expense again (the closest existing equivalent of asking for clarification from the employee's side).
5. **Second receipt while one is unconfirmed.** The earlier draft is kept as a draft in the app, and the chat now says so. Nothing is submitted without YES.

## 3. Not implemented (and why)

| Item | Reason |
|---|---|
| Verified real interactive buttons | Built and tested against a mocked Meta API (see `whatsapp-interactive-flow.md`); not verified for real because Meta locks outgoing messages (131031) |
| Approved message templates | Not created in Meta, and the account is blocked for business-started messages (141006, 141010, 131000). Outside the 24-hour window a free-form message is refused, logged, and the email notice is the fallback |
| Reimbursement notice (FR-WA-6) | Reimbursement tracking is not built |
| Separate embedded-text extraction for PDFs | Pages are rendered and read as images, which the existing tests cover |

## 4. Connected channels UI status

Web ([settings/page.tsx](../apps/web-vite/src/app/(app)/settings/page.tsx)): checked in a browser against the real backend with a throwaway user (deleted afterwards): Not connected, Connect WhatsApp, code, Open WhatsApp link to the company number with the code typed in, Connected by itself when the link completes, masked number, Disconnect, back to Not connected.
Mobile ([SettingsScreen.tsx](../apps/mobile/src/screens/SettingsScreen.tsx)): typecheck and lint pass, and the card renders on the connected phone as "WhatsApp, Not connected, Connect WhatsApp". The Connect, Open WhatsApp and Disconnect actions were **not** tapped on the phone.
The employee needs no Meta account and no token. Meta credentials stay in the server `.env`.

## 5. Workflow

1. Settings, Connect WhatsApp: the server makes a one-time code for this employee and organisation.
2. Open WhatsApp: the company number opens with "Link my Expense Tracker account: CODE". The employee presses Send.
3. Meta delivers the message to `/webhooks/whatsapp`. The signature is checked, the message id is stored once.
4. The code is matched, spent, and the sender's number is linked to that employee only. The reply "Linked." is sent. The card turns to Connected.
5. A linked employee sends a JPEG, PNG, WebP or PDF receipt, or describes an expense in text. The file is downloaded from Meta, checked, encrypted, stored and read by the AI. Receipt text is treated as data, never as instructions.
6. The chat shows merchant, date, amount, category, warnings and low-confidence fields. The employee replies YES, NO, or a correction (for example "amount 520"), or "details".
7. YES runs the company rules. A blocking violation stops submission with the reason. Otherwise the expense goes to the nearest active manager, or the finance queue. Automatic approval stays off unless finance sets it.
8. The approver decides in the app (approve, reject with reason, or ask for clarification). The employee gets a chat notice, within WhatsApp's 24-hour window, and an email.

## 6. Test results

| Suite | Result | Kind |
|---|---|---|
| Backend, whole suite (includes 12 link-flow and 37 interactive tests) | **454 of 454 pass**, 0 failed, 0 skipped, 0 cancelled (127 suites) | Simulated |
| New: code in a sentence, company number lookup and cache, link URL, link by prefilled message, reuse, expiry, wrong code, wrong channel, other organisation, disconnect, "details", second pending receipt | 12 of 12 pass | Simulated (signed webhook deliveries and the development simulator) |
| Web tests | 38 of 38 pass | n/a |
| Mobile tests | 6 of 6 pass | n/a |
| Typecheck: backend, web, mobile | 0 errors | n/a |
| Mobile lint | clean | n/a |
| Real WhatsApp message received through Meta (link message from a phone) | **1, linked successfully** | **Real** |
| Real WhatsApp message sent back to the phone | **Accepted by Meta, then failed: 131031 Business Account locked** (one attempt with the new token, after one refused with 131005; not repeated) | Real |
| Real receipt photo or PDF through WhatsApp | **Not yet tried** | Real |

Acceptance list (Phase 10), all **simulated**, covered by existing or new tests: linking, receipt image, scanned PDF path, text expense, extraction, confirmation, corrections, cancellation, unreadable receipt, duplicates and webhook retries, unlinked senders, expired codes, blocking rules, manager approval and rejection, finance routing, status updates, organisation isolation, disconnection.
**Not covered by any test:** real WhatsApp delivery; a real scanned-PDF receipt through the real AI provider; real notifications on WhatsApp.

**Update:** interactive buttons and lists, the 24-hour window, delivery-failure recording and a send breaker were added afterwards. Details, tests and the real-vs-simulated table are in [whatsapp-interactive-flow.md](whatsapp-interactive-flow.md). The integration is **not production-ready** until real two-way interactive messaging is verified.

While Meta blocks outgoing messages, the whole flow can be exercised with dummy data in the in-app **Test chat** (simulated messages, same pipeline): see [whatsapp-test-chat.md](whatsapp-test-chat.md). Its messages are never reported as WhatsApp delivery. Skipped on purpose until approved: Meta business verification, business profile, payment method, account unlock, app publishing, production deployment, paid hosting, approved message templates.

## 7. Files changed

Backend: `channels/whatsappNumber.ts` (new), `channels/linking.ts`, `routes/corp/channels.ts`, `pipeline/replyParser.ts`, `pipeline/format.ts`, `pipeline/process.ts`, `tests/whatsappLinkFlow.test.ts` (new).
Web: `settings/page.tsx`. Mobile: `SettingsScreen.tsx`. Config: `.env.example` (new optional `WHATSAPP_BUSINESS_NUMBER`). Docs: this file.

## 8. Remaining Meta configuration (checked 2026-12-03)

| Item | State |
|---|---|
| Access token | Valid, but **temporary, expires 2026-12-03 07:00 UTC** |
| App secret, app id, WABA id, phone number id, verify token | Present and accepted by Meta |
| Callback URL and `messages` subscription | Registered and active at the ngrok address |
| WABA subscribed to the app | Yes |
| Sender number | Meta test number, connected, quality green |
| Account health | **Blocked** for business-started messages: 141006 payment method, 141010 business not verified, 131000 business profile missing Legal Name, Country, Website |
| Webhook delivery | **Works for real messages in Development mode:** one real inbound message arrived signed and was accepted. The dashboard Test button itself has still not produced a request |
| Recipient verification | **Not confirmed** for +91 7418694378 |
| App published | **No**, and it did not stop this inbound message. Live mode may still be needed for other numbers and for production |
| Sending replies | **131005 is fixed:** a System User token (never expires; business_management, whatsapp_business_management, whatsapp_business_messaging) is accepted by the send API. **But delivery fails:** Meta's status webhook for the test message says `failed`, error **131031 "Business Account locked"** (details: "Business account has been locked"), received 2026-12-03 06:38 UTC. Meta's docs tie 131031 to a policy-enforcement lock or data that does not match the account. The account's health check lists 141006 (payment method), 141010 (business not verified) and 131000 (business profile incomplete: Legal Name, Country, Website) |
| Client certificate option | Not expected to block delivery (Meta presents a certificate and the server may ignore it); not proven |

## 9. Exact manual steps for you

1. **Fix sending (131005).** In Meta Business settings, Users, System users: create or open a system user, assign **both** the app (full control) and the WhatsApp account (full control), generate a token with `whatsapp_business_messaging` and `whatsapp_business_management`, expiry Never, and put it in `.env` as `WHATSAPP_ACCESS_TOKEN`. The current token is a temporary user token that expires 2026-12-03 07:00 UTC anyway. If 131005 continues with that token, open a Meta support case quoting the fbtrace_id above.
2. Optional: the dashboard **Test** button next to `messages`, to see the sample event in `http://127.0.0.1:4040`.
3. Real receipt test: from the linked phone send a receipt photo (and a PDF) to +1 555-191-7713. Until replies work, the draft appears in the app as waiting for confirmation; send YES from WhatsApp to submit it, and approve it in the app.
5. For notifications outside 24 hours: fix 141006, 141010 and 131000 in Meta, then create and get templates approved.
6. In the app: Settings, Connect WhatsApp, Open WhatsApp, Send. Then send a receipt photo and a PDF.

## 10. PRD compliance (WhatsApp)

| Requirement | Status |
|---|---|
| FR-WA-1 Signed webhook, reject otherwise | Met (simulated) |
| FR-WA-2 Identify only by a verified linked number; strangers get one generic reply and nothing stored | Met (simulated) |
| FR-WA-3 Natural-language text expense, ask for what is missing one at a time | Met (simulated) |
| FR-WA-4 Summary, reply YES or correct | Met (simulated) |
| FR-WA-5 "status" | Met (simulated) |
| FR-WA-6 Notify on approval, rejection, clarification, reimbursement | Approval, rejection, clarification built; **reimbursement not built** |
| FR-WA-7 Messaging window and templates | Window respected (failure is logged, email fallback). **Templates not built** |
| FR-WA-8 Duplicate deliveries ignored | Met (simulated) |
| FR-WA-9 Phone verification | Met by the reverse flow (code sent from the phone) |
| Never submits before employee confirmation | Met |
| AI never approves; automatic approval off by default | Met |
| Policy: blocking stops submission | Met |
| Real end-to-end on WhatsApp | **Not met: blocked on Meta** |

## Real two-way WhatsApp: what Meta allows (checked 2026-12-03)

- The Cloud API sends interactive reply buttons (up to three) to a person who has messaged within the last 24 hours; nothing needs approval for those. Outside the window only approved templates can be sent (Meta: [send messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages)).
- Meta's setup guide creates a free test number automatically ([get started](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started)). Meta's pages do not state that this number is exempt from account health checks.
- This account: WhatsApp Business Account "Test Messaging Account", review APPROVED, business verification `not_verified`; health status BLOCKED for the payment method (141006), business verification (141010) and missing business profile fields (131000: Legal Name, Country, Website). Sends are accepted, then reported failed with 131031 (account locked). Meta does not publish why a given account is locked.
- Not possible without Meta changing the account: delivering any outgoing message from this account. No unofficial automation is used or wanted.
- Officially supported ways forward, none done yet: (1) complete the business profile (free, needs the legal name); (2) open a Meta Direct Support case quoting the account and an fbtrace id; (3) create a fresh app and test WhatsApp account in a new business portfolio and re-link it (free; whether Meta leaves it unlocked is not documented, so unproven).
