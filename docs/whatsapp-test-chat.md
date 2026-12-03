# In-app Test chat (simulated WhatsApp-style chat)

**Every message in the Test chat is a simulated test message. None of it goes through WhatsApp, and none of it counts as real WhatsApp delivery.** It exists so the whole expense flow can be exercised with dummy data while Meta blocks outgoing messages (131031). It is for development and authorised demos only.

## What it is

A chat page inside the web app (sidebar: **Test chat**) that drives the **same** pipeline as WhatsApp: the same ingest and queue, `processMessage`, interactive handlers (acknowledgement, card, Confirm / Edit / Cancel, field list), AI extraction, duplicate detection, policy engine, approval routing and notifications. Only the last step differs: what the system says is written to an on-screen transcript (`SimulatedMessage`) instead of being sent to Meta. There is no separate expense system.

## Turning it on

Set `ENABLE_DEV_SIMULATOR=true` in the backend `.env` (and restart). It is refused when `NODE_ENV=production`; the routes answer 404 and the page says it is unavailable. It needs a normal login: the signed-in person chats as themself (their own test chat id is created for them). No credential is typed or minted.

## Using it

1. Open **Test chat** as an employee. Attach a receipt photo or PDF, or type an expense.
2. The system acknowledges, then shows the extracted details with **Confirm expense / Edit details / Cancel** buttons (clickable). **Edit details** opens a field list. Duplicate and unreadable receipts get the same warnings as WhatsApp. Company policies apply.
3. In another browser window open **Test chat** as the manager (this links the manager's test chat). Approve, reject or ask for clarification in the app; the employee's Test chat shows the notice, and **Update details** sends the answer back.
4. Expenses made here appear on Expenses, Approvals and the dashboard like any other (source channel `CONSOLE`).
5. **Start over** clears your own transcript and half-finished conversation (expenses stay).

## Labelling and honesty

- Every bubble shows a "Test message" badge and the page shows "TEST MESSAGE: simulated in the app, not sent through WhatsApp".
- Notices are recorded on the expense as `expense.notified` with channel `CONSOLE`, outcome `simulated_test_message` and a note saying it was NOT sent through WhatsApp, never `accepted_by_provider`.
- The WhatsApp 24-hour window and the send pause do not apply to it (nothing is sent).

## Routes (authenticated)

`GET /corp/simulator/status`, `GET /corp/simulator/messages`, `POST /corp/simulator/send` (`text`, `fileBase64` + `filename`, or `reply: {id, title}`), `POST /corp/simulator/reset`. Older `POST /dev/simulate` (plain text commands, unauthenticated, dev only) is unchanged.

## When Meta is unblocked

Nothing needs rebuilding: WhatsApp and the Test chat share every handler. Then run real two-way acceptance on the Meta test number (see `whatsapp-interactive-flow.md`).

## Page features

WhatsApp-style header, chat history, message timestamps with ticks, a "Simulation – Test environment" banner, a "Test message" badge on every bubble, text input, attach button (photo or PDF, scanned PDFs included), camera button (opens the camera on phones, a file picker on desktop), receipt image preview inside the chat, a "Reading your receipt…" indicator while the AI extracts, clickable buttons and a field list, and automatic acknowledgement. A receipt can be attached directly with no command. Responsive: desktop sidebar layout and phone layout with the bottom bar.

## Local URL

Web app: http://localhost:5173/test-chat (the sidebar entry **Test chat** appears only when the backend runs with `ENABLE_DEV_SIMULATOR=true`). The backend must be started with that variable, for example:

```powershell
$env:ENABLE_DEV_SIMULATOR='true'; corepack yarn workspace @repo/backend dev
```

## Verification

**Automated (simulated, no network):** `apps/backend/tests/simulatorChat.test.ts`, 13 tests: off unless enabled, login required, acknowledgement and card with three buttons, edit via field list, confirm to the approval queue, manager notice, approval, rejection and clarification notices recorded as simulated, cancel confirmation, scanned PDF, large (400 KB) photo, duplicate warning, unreadable receipt, blocking policy, per-person and per-company isolation, reset.

**Browser walkthrough (2026-12-03, dummy data, real AI reader, demo accounts: employee, manager, finance admin):** photo receipt read correctly (merchant, invoice number, total, GST, UPI, suggested category); Edit details, field list, amount corrected to 400; Confirm submitted it; scanned PDF read and confirmed; the same receipt again showed the duplicate warning, then Cancel asked first and "Yes, cancel" discarded it; an unreadable image got the clear-photo reply and was kept; the expenses page and the manager's Approvals queue showed the same expenses; the manager approved one and rejected the other with a reason; both notices appeared in the employee's Test chat; the expense timeline says "Simulated test message in the app test chat. It was not sent through WhatsApp."; phone-width layout checked. Screenshots: `docs/test-chat-screenshots/`.

**Defects found by this and fixed:** the global 100 KB JSON limit rejected real receipt photos ("That request is too large"); the new table lacked row level security (caught by the existing RLS test); the expense timeline would have described a simulated notice as accepted by WhatsApp.

Not covered: the mobile app has no Test chat screen (web only); the camera button was not exercised on a real phone camera; the manager and finance policy screens were used only as far as the walkthrough above.

## Developer tool only (hidden from normal navigation)

The real WhatsApp app is the intended interface. The Test chat is a developer tool for the time Meta blocks outgoing messages. It is not in employee navigation by default: the web sidebar and the mobile More menu show it only when the server has `ENABLE_DEV_SIMULATOR=true` **and** the client is built with `VITE_SHOW_DEV_TOOLS=true` (web) or `EXPO_PUBLIC_SHOW_DEV_TOOLS=true` (mobile). The web page also stays reachable at `/test-chat` while the simulator is on.
