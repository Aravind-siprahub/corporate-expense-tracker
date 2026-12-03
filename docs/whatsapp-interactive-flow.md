# WhatsApp interactive expense flow (2026-12-03)

**Status: built and tested with a mocked Meta API. NOT production-ready.** Real two-way interactive messaging has not been verified, because Meta rejects every outgoing message from this account with error 131031 (Business Account locked). Real inbound messages (link message, receipt photo, scanned PDF, YES) did work through Meta earlier; nothing outgoing was delivered.

## 1. Audit before this work

Plain-text replies only; no buttons or lists; no per-expense ids in replies; notices to employees were plain text; no 24-hour window check on notices to approvers; the window ignored the time the employee really sent a message; a failed delivery was invisible to the employee and the audit trail.

## 2. What was built

| Area | Behaviour | Code |
|---|---|---|
| Interactive messages | Up to 3 reply buttons (title 20 chars) or a list (10 rows, title 24 chars); every interactive message carries a plain-text fallback for channels without buttons | `channels/types.ts`, `channels/whatsapp.ts` (`buildInteractive`) |
| Inbound taps | `button_reply` and `list_reply` become replies; ids that do not match our pattern are dropped | `channels/whatsapp.ts` |
| Expense-bound ids | `cf:`, `ed:`, `ca:`, `xc:`, `kp:`, `ef:<field>:` plus the expense id; the lookup is scoped to the organisation and the submitting employee, so a forged or foreign id finds nothing | `pipeline/interactive.ts`, `pipeline/process.ts` |
| Receipt flow | Acknowledgement, then a card with Confirm / Edit / Cancel; Edit shows a field list; Cancel asks first; each pending expense is independent; conversation state is stored in the database and survives a restart | `pipeline/process.ts` |
| Notices | Submitted, blocked, auto-approved, approved, rejected (with reason), clarification (with an Update details button) | `approvalService.ts`, `pipeline/interactive.ts` |
| 24-hour window | The window is 24 hours from the employee's last message (Meta's own message timestamp) or from the verified link message. Employee and approver windows are independent. Outside the window nothing is attempted; the audit log records `expense.notification_unavailable` | `channels/notify.ts` |
| Timestamps | Late deliveries are dated from when the employee sent them; duplicate deliveries are stored once and never move the window; missing, malformed, future (>5 min) or older than 8 days timestamps fall back to the time received | `channels/whatsapp.ts` (`sentAtOf`), `channels/ingest.ts`, `channels/linking.ts` |
| Delivery failures | A `failed` status webhook is recorded on the expense (`expense.notification_failed`) and in the audit log; processing is never interrupted | `channels/deliveryStatus.ts`, `routes/whatsappWebhook.ts` |
| Send breaker | After a 131031 report, WhatsApp sends pause (default 60 minutes, `WHATSAPP_PAUSE_MINUTES`) so the locked account is not hit repeatedly; rebuilt from the audit log after a restart | `channels/sendBreaker.ts` |
| Web and mobile | Expense detail shows a reference (`EXP-` plus last 8 characters) and the notification timeline (sent, not sent, unavailable, failed) | web `expenses/[id]/page.tsx`, mobile `ExpenseDetailScreen.tsx` |

## 3. Defects found and fixed

- Approver notices ignored the 24-hour window: added the same check.
- A newly linked employee had no inbound message, so the window looked closed: the link message now counts, dated from Meta's timestamp.
- A draft deleted elsewhere swallowed the employee's next message: stale state is cleared, YES/NO/EDIT get "already dealt with", other text is handled as a new message.
- Password-protected PDFs now give a specific reply instead of a generic failure.

## 4. Tests

| Suite | Result | Kind |
|---|---|---|
| `tests/whatsappInteractive.test.ts` | 37 of 37 | **Simulated** (mocked Meta, signed webhook events, controlled clock) |
| Backend, whole suite | 454 of 454 | Simulated |
| Web | 38 of 38 | n/a |
| Mobile | 6 of 6 | n/a |
| Typecheck backend, web, mobile; mobile lint | 0 errors | n/a |

## 5. Real vs simulated

| Real (through Meta) | Simulated |
|---|---|
| Inbound link message, receipt photo, scanned PDF, YES, extraction, storage, routing | Every button, list, notice and window test (Meta mocked) |
| One outgoing send: accepted, then `failed` 131031 | All outgoing delivery |

Not verified: real outgoing delivery; real two-way button taps; real duplicate-photo and unreadable-image tests.

## 6. PRD checklist (interactive)

| Requirement | Status |
|---|---|
| Confirm / Edit / Cancel by button | Met (simulated) |
| Multiple pending expenses independent | Met (simulated) |
| Notices on approval, rejection, clarification | Met (simulated); reimbursement notice not built |
| 24-hour window respected, no duplicate notices, failures do not stop processing | Met (simulated) |
| State survives a restart | Met (simulated) |
| Web and mobile show the same notification history | Met |
| Message templates outside the window | **Not built**; needs 141006, 141010, 131000 fixed and templates approved |
| Real two-way interactive messaging | **Not met**: blocked on 131031 |

## 7. Remaining blockers

Meta lock 131031 (payment method, business verification, business profile: done by the account owner); then a real two-way test; approved templates; legal company name and monitored privacy email (pending management); real duplicate and unreadable image tests.
