# WhatsApp internal POC: demo number, no linking (2026-12-04)

Dummy data only. Real WhatsApp is the interface; the in-app Test chat is hidden and is not the employee interface.

## Backend-authorised demo number

Set two values in the server `.env` (never in a web or mobile app):

```
WHATSAPP_DEMO_NUMBER=+91XXXXXXXXXX      # your number, with country code
WHATSAPP_DEMO_EMAIL=demo.employee@example.test   # the demo employee's login email
```

Behaviour (`apps/backend/src/channels/demoAuth.ts`, wired into `channels/ingest.ts`):

- A message from exactly that number is treated as that employee. No Connect WhatsApp, no one-time code. The link is created on the first message (or when that employee opens Settings) and audited as `channel.demo_authorised`.
- Any other number is still a stranger: nothing is stored, no expense is created, no company information is returned.
- Both values are required, the number must match as a whole, the email must belong to exactly one active member, and a number already linked to someone else is never moved.
- Off in production unless `WHATSAPP_DEMO_ALLOW_PRODUCTION=true` is set deliberately.
- Settings shows the number as Connected, "Set up by your administrator", with no Disconnect (the API also refuses to remove it, 409).
- The one-time-code linking (`channels/linking.ts`, the link-code and unlink routes, the Connect card for other employees) is kept for future production use.

There is no payment or reimbursement step anywhere in the WhatsApp expense flow, and the app needs no payment method.

## Chat wording (real WhatsApp)

1. "Receipt received. Extracting your expense details..."
2. Card: Expense details extracted, Merchant, Date, Invoice number, Amount, GST, Payment method, Category, then "Please review and confirm your expense." with real reply buttons Confirm expense, Edit details, Cancel.

Everything else (edit list, cancel confirmation, errors, duplicates, policy, approval routing) is described in [whatsapp-interactive-flow.md](whatsapp-interactive-flow.md).

## Meta status (checked 2026-12-04, read-only Graph health call)

Still `can_send_message: BLOCKED`. Phone number CONNECTED, quality GREEN. Open items: 131000 business profile incomplete (Legal Name, Country, Website), 141010 business verification, 141006 payment method (Meta says it blocks business-initiated conversations), and delivery failures with 131031. Receiving works; delivering replies does not.

Minimum official actions, in order, none done by the code: (1) complete the free business profile in Business Suite, Settings, Business info; (2) send the support case in [meta-support-request.md](meta-support-request.md); (3) only if Meta insists, business verification. A payment method is not needed for replies inside the 24-hour window according to Meta's own message, but 131031 is not explained by it. No unofficial library, no new account and no workaround was used.
