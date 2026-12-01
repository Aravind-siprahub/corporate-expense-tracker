# Channel integration requirements: WhatsApp, Slack and email

Status: **requirements only. Nothing in this document is built or tested** (Phases 11 and 12 have not started).
What exists today is the shared pipeline all three channels will plug into, tested with a simulator only.

No credentials, company policies or limits are assumed. Every item marked **Needs decision** or **Needs account** must be
supplied by the company. Never put real values in this repository; they go in the backend `.env` only.

## 1. What already exists (and is reused)

The common pipeline (Phase 13) is the same for every channel. A channel only needs an adapter that does three things:

1. **Verify and normalise** what the provider sends into a `NormalizedMessage` (sender id, provider message id, text, attachment reference).
2. **Fetch an attachment** (`fetchAttachment`) when the pipeline asks for the file bytes.
3. **Send a plain-text reply** (`send`).

Already handled for all channels, so adapters do not repeat it: unknown senders get one generic reply per day and nothing is stored;
one-time link codes (sent from the account being linked, hashed, 15 minutes, single use); the same provider message id is processed
once; a background queue with retries; receipt reading; the confirm/correct conversation; policy checks; approval routing.

Not yet built for any channel: the webhook endpoints themselves, signature checks against real provider payloads, the screens that
show an employee their link code, and chat notifications when a manager decides.

## 2. WhatsApp (Phase 11)

| Item | Detail | Who provides |
|---|---|---|
| Meta business account and verification | Needed before a production number can message at scale. Verification time is outside our control. | **Needs account** (company) |
| WhatsApp Business phone number | A number not already registered as a personal WhatsApp account. | **Needs account** |
| Access token and phone-number id | Stored as backend environment variables. A permanent system-user token is preferred over a temporary one. | **Needs account** |
| App secret | Used to verify each incoming webhook's signature (`X-Hub-Signature-256`). Requests with a bad signature are rejected. | **Needs account** |
| Webhook verify token | A random value we choose and enter in Meta's console for the one-time webhook handshake. | We generate |
| Public HTTPS address | Meta must reach a webhook URL. Local development needs a tunnel; production needs a hosted API. | **Needs decision** (hosting) |

Behaviour to build and test:
- Webhook handshake (GET) and message delivery (POST) with signature check; duplicate deliveries ignored.
- Text and image/PDF (document) messages. Media is downloaded in two steps (look up the media URL, then download with the token).
- Replies inside the 24-hour customer window are free-form. **Outside the window, WhatsApp only allows pre-approved message templates.**
  The reply flow must detect this and either use an approved template or say nothing rather than fail silently.
- Message templates (for example "an expense needs your confirmation", "your expense was approved/rejected") need Meta approval. **Needs decision:** wording and languages.
- Costs: conversations are billed by Meta. **Needs decision:** budget and who owns the account.

Open questions: which employees may use WhatsApp; whether group chats must be refused (recommended: yes); data-retention rules for chat content.

## 3. Slack (Phase 12)

| Item | Detail | Who provides |
|---|---|---|
| Slack workspace admin approval | A workspace admin must approve installing the app. | **Needs account** |
| Slack app | Created in the company's Slack workspace. | **Needs account** |
| Bot token | Stored in the backend environment only. | **Needs account** |
| Signing secret | Verifies every incoming event (timestamp and signature, with a short replay window). | **Needs account** |
| Public HTTPS address | For the Events API request URL and its one-time URL verification. | **Needs decision** (hosting) |

Scopes to request (the minimum, to be confirmed against Slack's current list when building): read direct messages to the bot,
read files shared with the bot, post messages. Nothing that reads channels the bot is not in.

Behaviour to build and test:
- URL verification challenge; event delivery with signature and timestamp checks; Slack retries must not create duplicates (use the event id).
- Direct messages to the bot only. Messages in public channels are ignored.
- File download needs the bot token in the request header (the file URL alone is private).
- Replies are posted back in the same direct message.
- Linking: the employee sends their code to the bot, as for WhatsApp.

Open questions: single workspace or several (multi-workspace needs OAuth install and stored tokens per workspace); whether approvals should also have buttons in Slack (not planned).

## 4. Email (Phase 12)

| Item | Detail | Who provides |
|---|---|---|
| A mailbox that receives expenses | For example `expenses@<company domain>`. | **Needs decision** |
| Microsoft Entra app registration | Application permission to read that one mailbox and send replies. Admin consent required. | **Needs account** (IT admin) |
| Mailbox access restriction | Restrict the app to that mailbox only (an application access policy), not the whole tenant. | **Needs decision** (IT admin) |
| Delivery method | Either polling the mailbox on a schedule, or Graph change notifications to a public address. Polling needs no public address. | **Needs decision** |

Alternatives, if the company does not use Microsoft 365: a Google Workspace mailbox, or a provider's inbound-email webhook. Not designed here.

Behaviour to build and test:
- Identify the sender by their email address matched to a linked employee. **Email sender addresses can be forged**, so the link must be confirmed by a code that the employee proves from the mailbox (as for chat), and mail failing sender authentication (SPF/DKIM/DMARC results in the headers) should be refused. **Needs decision** on strictness.
- Attachments: JPEG, PNG, WebP and PDF only, same size limits as the app. Inline images and signatures are ignored.
- One message may contain several receipts; the first POC version can take the first valid attachment and tell the sender.
- Replies go to the sender only. Auto-replies, bounces and mailing-list messages must be detected and ignored so they cannot loop.
- Existing simulated email delivery is for notifications only; real sending needs the Entra app and a sender address (**Needs account**).

## 5. Decisions needed from management (all channels)

1. Which channels go live first, and for which employees.
2. Who owns and pays for the WhatsApp account, and the hosting that gives webhooks a public address.
3. Wording and approval of WhatsApp message templates (and languages).
4. How long chat messages and receipt files are kept (the retention setting built in Phase 14 needs a number from the company; none is assumed).
5. Whether mail that fails sender authentication is refused or only flagged.
6. Whether employees may submit on behalf of someone else (not supported today).
7. The AI vendor's data terms for receipts sent by chat (receipt images leave the company's systems when read by a hosted model).

## 6. Test plan (per channel, before it can be called done)

- Signature check rejects a tampered body and an old timestamp.
- The same delivery twice creates one expense.
- An unknown sender gets one generic reply and nothing is stored.
- Linking works from the real account and fails for a wrong or expired code.
- A photo, a PDF and a text message each create an expense that waits for confirmation.
- A blurry or unreadable receipt asks for details by message and keeps the file.
- A policy that blocks stops the submit and says why.
- Provider outage or timeout: the message is retried, then the sender gets an apology.
- A real end-to-end run with a real device or mailbox, recorded in the test report.
