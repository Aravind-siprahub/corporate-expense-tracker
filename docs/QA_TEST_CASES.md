# Family Expense Tracker: QA Test Suite

**Version:** 1.0 | **Basis:** the actual source code on branch `as/vite` (backend routes, Prisma schema, shared validators, web-vite and mobile clients).
**Important:** these test cases were *derived from reading the code*. None of them has been executed yet. Where the code is silent, the Expected Result says "verify" and the case is a risk to confirm, not a known defect.

---

## 0. How to read this document

- **Implementation status** (Section 1) separates what is *Implemented and testable*, *Partially implemented*, and *Missing / not implemented*.
- **Section 2** holds executable test cases for implemented and partial features. **Section 3** holds placeholder cases for missing features (status BLOCKED until built).
- IDs: `EXP-<MODULE>-<nnn>`. Platforms: **W** = web (Vite/React/PWA), **M** = mobile (Expo), **API** = backend, **DB** = PostgreSQL (Neon).
- Money is stored as integer paise (₹1 = 100 paise). Maximum single amount = 2,000,000,000 paise = **₹2,00,00,000 (₹2 crore)**. Amounts must be positive integers; ₹0 is rejected.
- Test accounts: create `A1` (family admin), `M1` (member), `M2` (second member), `X1` (admin of a *different* family), `U0` (user with no family).

---

## 1. Implementation status (from the code)

### 1A. Implemented and testable
| # | Feature | Where it lives |
|---|---|---|
| 1 | Registration (name 2-80, email, password 8-128), welcome email | `POST /auth/register` |
| 2 | Login, logout (client-side token removal), 30-day sliding JWT, `x-refresh-token` | `POST /auth/login`, `requireAuth` |
| 3 | Forgot / reset password via 8-char emailed code (30 min expiry, 5 tries, one use) | `POST /auth/forgot`, `/auth/reset` |
| 4 | Profile: change name, email, password | `PATCH /me` |
| 5 | Create family (creator becomes ADMIN), rename family (admin) | `POST/PATCH /family` |
| 6 | Invite member by email (7-day code + link, replaces older open invite) | `POST /family/invites` |
| 7 | Accept invite by code or link token; code lock after 5 wrong tries | `POST /invites/accept` |
| 8 | Roles ADMIN / MEMBER; remove member (soft); revoke pending invite | `family.ts`, `requireAdmin` |
| 9 | Add / edit / delete expense; list with filters, sort, pagination | `expenses.ts` |
| 10 | 14 default categories + custom categories (any member adds; admin deletes if unused) | `categories.ts` |
| 11 | Payment mode: CASH, UPI, CARD, BANK_TRANSFER on each expense | `expenses.ts`, validators |
| 12 | Saved cards / bank accounts (last-4 only, AES-256-GCM, password-gated reveal, defaults, soft delete) | `paymentMethods.ts` |
| 13 | Income entries (SALARY / OTHER) per month and per earner | `income.ts` |
| 14 | Monthly total budget + category budgets (admin) | `budgets.ts` |
| 15 | Over-budget alert on expense save (category budget only); near-budget (>=80%) and over-budget lists on summary | `budgetAlert`, `summary.ts` |
| 16 | Dashboard / reports summary: totals, savings rate, by category, by member, previous-month change | `GET /summary` |
| 17 | Search (note text only), filters (category, member, payment mode, month, date range), sort by date/amount | `GET /expenses` |
| 18 | INR formatting with Indian digit grouping (`en-IN`), live amount input formatting | `format.ts` |
| 19 | Web PWA install, Android (Capacitor), Expo mobile app | clients |

### 1B. Partially implemented
| # | Feature | Gap |
|---|---|---|
| P1 | **Search** | Matches the `note` field only. Category name, amount, member name are not searched. |
| P2 | **Budget limit alerts** | Over-budget alert fires only for *category* budgets, not the total monthly budget. No push or email alert; shown only at save time and on the dashboard. |
| P3 | **UPI** | Available as a payment mode label on expenses. Saved UPI IDs are *not* creatable (`type` accepts only CARD and BANK). |
| P4 | **Accept / Reject invitation** | Accept works. The invitee cannot reject; only the admin can revoke. |
| P5 | **Roles and permissions** | Two roles only. No role change, no admin transfer, no "leave family" for members, admin cannot remove themselves. |
| P6 | **Session expiry** | Token expiry handled. Tokens are *not* revoked on password change or reset (stateless JWT). |
| P7 | **Delete expense** | Hard delete (no soft delete, no undo). |
| P8 | **Export** | No export route in the API or clients (found none in a code search). |
| P9 | **Dates** | Server `currentMonth()` uses UTC, so month defaults can differ from IST between 00:00 and 05:30 IST. |

### 1C. Missing / not implemented
Recurring expenses; split expenses between family members; push / in-app / email notifications for budgets; data export (CSV/PDF); invitation rejection by invitee; role change / transfer admin / leave family; delete account (only an ops script `user:delete`); duplicate-expense detection; idempotency key for double submit; future-date restriction; saved UPI IDs; email verification on signup; MFA; multi-currency (INR only, by design).

---

## 2. Test cases: implemented and partial features

Priority legend: **C** = Critical, **H** = High, **M** = Medium, **L** = Low. The Priority column spells the words out.

### 2.1 Authentication: registration, login, logout, session

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-AUTH-001 | Registration | Register with valid details | Email not registered | Open Create Account, fill form, submit | Name `Priya Sharma`, `priya@example.com`, `Pass@1234` | 201; token returned; user lands on onboarding (no family); user row created; password stored as bcrypt hash, not plain text | Critical | Functional |
| EXP-AUTH-002 | Registration | Duplicate email | `priya@example.com` exists | Register again with same email | `priya@example.com` | 409 "An account with this email already exists"; no second row | Critical | Negative |
| EXP-AUTH-003 | Registration | Email case and spaces are normalised | `priya@example.com` exists | Register with ` PRIYA@Example.COM ` | ` PRIYA@Example.COM ` | Treated as the same email: 409 (email trimmed and lower-cased) | High | Validation |
| EXP-AUTH-004 | Registration | Name too short | None | Submit name of 1 char | `P` | 400 message mentions name; no user created | High | Validation |
| EXP-AUTH-005 | Registration | Name too long | None | Submit 81-character name | 81 x `a` | 400; 80 chars accepted | Medium | Validation |
| EXP-AUTH-006 | Registration | Password too short | None | Submit 7-char password | `Pass@12` | 400 "Password must be at least 8 characters" | High | Validation |
| EXP-AUTH-007 | Registration | Password boundary 8 and 128 | None | Register with 8-char, then 128-char, then 129-char password | `Abcd@123`; 128 x `a`; 129 x `a` | 8 and 128 accepted; 129 rejected with 400 | Medium | Edge Case |
| EXP-AUTH-008 | Registration | Invalid email formats | None | Submit each invalid email | `plainaddress`, `a@`, `@b.com`, `a b@c.com` | 400 for each; no user created | High | Validation |
| EXP-AUTH-009 | Registration | Empty fields | None | Submit blank form | all empty | Inline validation on each field; no API call or 400 | High | Validation |
| EXP-AUTH-010 | Registration | Unicode / Hindi name | None | Register with Devanagari name | `प्रिया शर्मा` | Accepted; name displays correctly on web and mobile, in lists and emails | Medium | Edge Case |
| EXP-AUTH-011 | Registration | Injection in name | None | Register with script and SQL text | `<script>alert(1)</script>`, `Robert'); DROP TABLE users;--` | Stored as plain text; never executed; displayed escaped in UI and email | Critical | Security |
| EXP-AUTH-012 | Registration | Welcome email sent | Mail configured | Register | valid email | Welcome email received, in the background; sign-up does not wait for mail; a mail failure does not fail sign-up | Medium | Integration |
| EXP-AUTH-013 | Registration | Rate limit | None | Send 31 register/login calls within 15 min from one IP | any | 31st call returns 429 | Medium | Security |
| EXP-AUTH-014 | Registration | Double-tap Create Account | None | Tap submit twice fast | valid data | Only one user; second call returns 409 or button is disabled | High | Edge Case |
| EXP-AUTH-015 | Login | Valid login | User exists | Log in | correct credentials | 200; token stored; Dashboard (or onboarding if no family) shows | Critical | Functional |
| EXP-AUTH-016 | Login | Wrong password | User exists | Log in with wrong password | `Wrong@123` | 401 "Invalid email or password" | Critical | Negative |
| EXP-AUTH-017 | Login | Unknown email gives the same message | None | Log in with unknown email | `nobody@example.com` | Same 401 text as wrong password (no account enumeration) | High | Security |
| EXP-AUTH-018 | Login | Login with different email case | User exists | Log in using upper-case email | `PRIYA@EXAMPLE.COM` | Succeeds | Medium | Functional |
| EXP-AUTH-019 | Login | Brute-force protection | User exists | 31 wrong attempts in 15 min | any | 429 after the limit; correct password also blocked until the window ends | High | Security |
| EXP-AUTH-020 | Login | Response never leaks hash | User exists | Inspect login and `/me` JSON | n/a | Only id, email, name; no `passwordHash` | Critical | Security |
| EXP-AUTH-021 | Login | Remembered session after app restart | Logged in | Close and reopen app (W and M) | n/a | Still logged in; no extra 401; stays on the same family | High | Functional |
| EXP-AUTH-022 | Logout | Logout clears session | Logged in | Tap Log Out (web Settings; mobile More/Settings) | n/a | Returns to login; token removed from storage; back button does not reveal data | Critical | Functional |
| EXP-AUTH-023 | Logout | API after logout | Logged out | Re-use the old token against `/expenses` | old token | Server still accepts it until expiry (stateless JWT). **Record as known risk P6.** Verify and report | High | Security |
| EXP-AUTH-024 | Session | Expired token | Token older than 30 days (or secret changed) | Call any protected route | expired token | 401 with code `SESSION_EXPIRED`, message "Your session expired"; client logs out cleanly | High | Security |
| EXP-AUTH-025 | Session | Tampered token | Logged in | Edit one character of the JWT and call API | tampered token | 401 `SESSION_EXPIRED`; no data returned | Critical | Security |
| EXP-AUTH-026 | Session | Missing / malformed header | None | Call `/expenses` with no header, `Bearer`, and `Basic xyz` | n/a | 401 each time | High | Security |
| EXP-AUTH-027 | Session | Sliding refresh | Token issued more than 24 h ago | Make any request | token aged >1 day | Response carries `x-refresh-token`; client stores it; session stays alive past original 30 days | Medium | Functional |
| EXP-AUTH-028 | Session | Same account on two devices | Logged in on phone and browser | Add expense on phone; refresh browser | n/a | Both sessions valid; browser shows the new expense; logout on one does not log out the other | High | Integration |
| EXP-AUTH-029 | Session | Deleted user with valid token | User removed by ops script | Call `/me` | old token | 401 "Please log in again"; no crash | Medium | Negative |
| EXP-AUTH-030 | Session | CORS from an unlisted origin | Web API live | Call API from a page on an unlisted origin in a browser | `https://evil.example` | Browser blocks the response (no CORS header) | High | Security |

### 2.2 Forgot / reset password

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-PWD-001 | Forgot password | Request a reset code | User exists, mail configured | Tap Forgot password, enter email | `priya@example.com` | 204; email with 8-char code (shown `ABCD-2345`) arrives; UI says "If an account exists..." | Critical | Functional |
| EXP-PWD-002 | Forgot password | Unknown email | None | Request reset for unknown email | `nobody@example.com` | Same 204 and same UI message; no email sent; no account enumeration | High | Security |
| EXP-PWD-003 | Reset password | Reset with valid code | Code received | Enter email, code, new password | code from email, `NewPass@123` | 204; can log in with new password; old password fails | Critical | Functional |
| EXP-PWD-004 | Reset password | Code typed in any case or with a dash or space | Code `ABCD2345` | Enter `abcd-2345` and `ABCD 2345` | variants | Both accepted (code is normalised) | Medium | Edge Case |
| EXP-PWD-005 | Reset password | Wrong code | Reset requested | Enter wrong code | `ZZZZ-ZZZZ` | 400 "That code is invalid or has expired"; attempt counter +1 | High | Negative |
| EXP-PWD-006 | Reset password | Lock after 5 wrong tries | Reset requested | Enter 5 wrong codes, then the right one | wrong x5 then correct | Correct code now fails with 400; user must request a new code | Critical | Security |
| EXP-PWD-007 | Reset password | Expired code | Code older than 30 min | Use the code after 31 min | expired code | 400 invalid or expired | High | Negative |
| EXP-PWD-008 | Reset password | Code is single use | Code already used | Use the same code again | used code | 400 | Critical | Security |
| EXP-PWD-009 | Reset password | New request invalidates the old code | Two requests made | Use the first code after requesting a second | code 1 | First code fails; second works | High | Functional |
| EXP-PWD-010 | Reset password | New password rules | Valid code | Submit 7-char and 129-char passwords | short and long | 400 for both | Medium | Validation |
| EXP-PWD-011 | Reset password | Code stored hashed | DB access | Inspect `PasswordReset.codeHash` | n/a | Only a 64-char SHA-256 hex; no plain code | High | Database |
| EXP-PWD-012 | Reset password | Reset-link prefill (web) | Email received | Open the link `/reset?email=..&code=..` | link | Fields pre-filled; page does not expose the code in server logs or other pages | Medium | Functional |
| EXP-PWD-013 | Reset password | Existing sessions after reset | User logged in on phone | Reset password on web | n/a | Phone session continues (tokens are not revoked). **Record as known risk P6** | High | Security |
| EXP-PWD-014 | Forgot password | Rate limit | None | 21 forgot/reset calls in 15 min | any | 429 after 20 | Medium | Security |
| EXP-PWD-015 | Forgot password | Mail server down | Mail failing | Request reset | valid email | Verify behaviour: request should not leak whether the user exists; no 500 crash | Medium | Negative |

### 2.3 User profile

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-PRO-001 | Profile | Change name | Logged in | Edit name and save | `Priya S` | `/me` shows new name; family members list and expense "by" labels update everywhere | High | Functional |
| EXP-PRO-002 | Profile | Change email | Logged in | Change email and save | `priya.new@example.com` | Updated; login with new email works; old email no longer logs in | High | Functional |
| EXP-PRO-003 | Profile | Email already in use | Another user owns the email | Change to that email | existing email | 409 "That email is already in use" | High | Negative |
| EXP-PRO-004 | Profile | Email change needs no password | Logged in | Change only the email, without the current password | n/a | Currently accepted (no re-authentication). **Security gap: confirm and report.** Account takeover risk if a device is left unlocked | High | Security |
| EXP-PRO-005 | Profile | Change password correctly | Logged in | Enter current and new password | `Old@1234` to `New@1234` | 200; new password works; old password fails | Critical | Functional |
| EXP-PRO-006 | Profile | Wrong current password | Logged in | Enter wrong current password | wrong | 400 "Current password is incorrect"; password unchanged | Critical | Negative |
| EXP-PRO-007 | Profile | New password without current | Logged in | Send `newPassword` only | API call | 400 "Current password is incorrect" | High | Security |
| EXP-PRO-008 | Profile | Empty update body | Logged in | Send `{}` | `{}` | 200 with unchanged user; no error | Low | Edge Case |
| EXP-PRO-009 | Profile | Pending invite after email change | Invite sent to old email | Change email, then accept invite | n/a | Invite (tied to the old email) cannot be accepted by the new email, per code. Verify message | Medium | Edge Case |
| EXP-PRO-010 | Profile | Profile on mobile and web stay in sync | Logged in on both | Change name on web; pull to refresh on mobile | n/a | Mobile shows the new name after refresh | Medium | Integration |

### 2.4 Family / household, invitations, roles

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-FAM-001 | Family | Create family | User U0 has no family | Onboarding: create family | `Sharma Family` | 201; role ADMIN; 14 default categories visible | Critical | Functional |
| EXP-FAM-002 | Family | Name length | U0 | Create with 1, 2, 80, 81 chars | boundaries | 1 and 81 rejected; 2 and 80 accepted | Medium | Validation |
| EXP-FAM-003 | Family | Already in a family | A1 in a family | Create another family | `Second` | 409 "You already belong to a family" | High | Negative |
| EXP-FAM-004 | Family | Family routes without a family | U0 | Call `/expenses`, `/summary`, `/budgets` | n/a | 403 "Create or join a family first" on each | High | Permission |
| EXP-FAM-005 | Family | Rename family (admin) | A1 | Rename | `Sharma Household` | 200; new name shows for all members | Medium | Functional |
| EXP-FAM-006 | Family | Rename family (member) | M1 | Try to rename | any | 403 "Only the family admin can do this"; UI hides the control | High | Permission |
| EXP-FAM-007 | Family | Members list with this month's spend | Two members have expenses | Open Family | n/a | Each member's spend equals the sum of their expenses for the month; removed members are not listed | High | Functional |
| EXP-FAM-008 | Family | Remove member | A1, M1 active | Admin removes M1 | M1 | 204; M1 marked inactive (not deleted); M1's past expenses stay in family totals | Critical | Functional |
| EXP-FAM-009 | Family | Removed member loses access | M1 removed, still holds a token | M1 calls `/expenses`, `/summary`, `/family` | M1 token | 403 "Create or join a family first" immediately; no data returned | Critical | Security |
| EXP-FAM-010 | Family | Admin cannot remove self | A1 | Remove own userId | A1 | 400 "Admins cannot remove themselves" | High | Negative |
| EXP-FAM-011 | Family | Member cannot remove anyone | M1 | Call DELETE `/family/members/:id` | M2 id | 403 | Critical | Permission |
| EXP-FAM-012 | Family | Remove an unknown or already removed member | A1 | Remove a bad id | `xyz` | 404 "Member not found" | Medium | Negative |
| EXP-FAM-013 | Family | Removed member can join another family | M1 removed | M1 creates or joins a different family | n/a | Allowed; sees only the new family's data, never the old one | High | Functional |
| EXP-FAM-014 | Family | Re-invite a removed member | M1 removed | Admin invites M1 again; M1 accepts | M1 email | M1 re-activated as MEMBER; old expenses still attributed to M1 | Medium | Functional |
| EXP-INV-001 | Invite | Send invite | A1 | Invite by email | `rahul@example.com` | 201 with code, expiry (7 days), `emailSent`; email delivered with code and link; shown once to admin | Critical | Functional |
| EXP-INV-002 | Invite | Invalid invite email | A1 | Invite with bad email | `rahul@` | 400 | Medium | Validation |
| EXP-INV-003 | Invite | Invite someone already in the family | M1 active | Invite M1's email | M1 email | 409 "That person is already in your family" | High | Negative |
| EXP-INV-004 | Invite | Duplicate invitation | Open invite exists | Invite same email again | same email | Older invite revoked; only the newest code works; list shows one pending invite | High | Edge Case |
| EXP-INV-005 | Invite | Old code after re-invite | Two invites sent | Accept using the first code | code 1 | 400 "That code is not valid" | High | Security |
| EXP-INV-006 | Invite | Accept with code | Invite exists; invitee registered with the invited email | Invitee enters code | code | 200; role MEMBER; invite status ACCEPTED; family data visible | Critical | Functional |
| EXP-INV-007 | Invite | Accept with email link | Invite email received | Open `/join?token=..` while logged in as the invited email | link | Joins the family; page shows the family name | High | Functional |
| EXP-INV-008 | Invite | Accept with a different account | Invite for `rahul@` | Logged in as `other@` uses the link token | token | 403 "invite was sent to a different email address" | Critical | Security |
| EXP-INV-009 | Invite | Code from a different account | Invite for `rahul@` | `other@` enters Rahul's code | code | 400 generic message; no hint the code exists | Critical | Security |
| EXP-INV-010 | Invite | Lock after 5 wrong codes | Invite exists | Enter 5 wrong codes, then the right one | wrong x5 | Right code now rejected; admin must send a new invite | Critical | Security |
| EXP-INV-011 | Invite | Expired invite | Invite older than 7 days (adjust `expiresAt` in test DB) | Accept | code | 400 invalid or expired; not in admin's pending list | High | Negative |
| EXP-INV-012 | Invite | Accept twice | Invite accepted | Use the code again | same code | 400 (status no longer PENDING) | High | Negative |
| EXP-INV-013 | Invite | Invitee already in a family | Invitee in another family | Accept | code | 409 "You already belong to a family"; invite stays PENDING | High | Negative |
| EXP-INV-014 | Invite | Revoke a pending invite | Open invite | Admin revokes | invite id | 204; code and link stop working | High | Functional |
| EXP-INV-015 | Invite | Member cannot send, list or revoke | M1 | Call POST/GET/DELETE on `/family/invites` | n/a | 403 on each | Critical | Permission |
| EXP-INV-016 | Invite | Invite list shows only live invites | Mix of pending, revoked, expired | Open the pending list | n/a | Only PENDING and unexpired shown | Medium | Functional |
| EXP-INV-017 | Invite | Email delivery failure | Mail down | Send invite | valid email | 201 with `emailSent=false`; admin still sees the code to share manually | High | Negative |
| EXP-INV-018 | Invite | Reject invitation | Invitee holds an invite | Look for a "Decline" action | n/a | **Not available** (partial feature P4); invite just expires or is revoked. Log as a gap | Medium | Functional |
| EXP-INV-019 | Invite | Code format | Invite created | Read the code | n/a | 8 chars from the safe alphabet (no 0, O, 1, I), shown as `ABCD-2345`; stored only as a hash | Medium | Database |
| EXP-INV-020 | Invite | Invite code visible on mobile | A1 on mobile | Send invite; use Copy Code | n/a | Large code shown; Copy Code gives "Copied"; clipboard holds the code | Medium | UI/UX |
| EXP-INV-021 | Invite | Accept rate limit | None | 31 accept attempts in 15 min | any | 429 after the limit | Medium | Security |
| EXP-ROLE-001 | Roles | Admin-only endpoints reject MEMBER | M1 | Call rename family, set budget, delete category, invites, remove member | n/a | 403 each time | Critical | Permission |
| EXP-ROLE-002 | Roles | Member edits own expense | M1 owns an expense | Edit it | amount change | 200 | High | Permission |
| EXP-ROLE-003 | Roles | Member edits another member's expense | M2 owns an expense | M1 sends PATCH | M2 expense id | 403 "You can only change your own expenses" | Critical | Permission |
| EXP-ROLE-004 | Roles | Admin edits and deletes any expense | M1 owns an expense | A1 edits then deletes | M1 expense id | Allowed; totals update | High | Permission |
| EXP-ROLE-005 | Roles | Every member can add custom categories | M1 | Add category | `Pet Care` | 201; visible to the whole family | Medium | Permission |
| EXP-ROLE-006 | Roles | Role escalation attempt | M1 | PATCH own membership role through any call | `role=ADMIN` | No such route; body fields ignored; role unchanged | High | Security |
| EXP-ROLE-007 | Roles | Admin leaves or hands over | A1 only admin | Look for transfer admin / leave | n/a | **Not available** (P5). Log as a gap | Medium | Functional |
### 2.5 Add expense

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-ADD-001 | Add Expense | Add a valid expense | In a family | Fill amount, category, date, payment mode, note; Save | ₹450.50, Groceries, today, UPI, `Weekly vegetables` | 201; popup "Expense added"; row appears in History; DB `amountPaise=45050`, correct family and user | Critical | Functional |
| EXP-ADD-002 | Add Expense | Amount = ₹0 | Add form | Enter 0 | `0` | Blocked in UI; API 400 (amount must be positive); nothing saved | Critical | Validation |
| EXP-ADD-003 | Add Expense | Negative amount | Add form | Enter negative (UI strips `-`; also call API directly) | `-100` / `amountPaise:-10000` | UI keeps digits only; API 400 | Critical | Negative |
| EXP-ADD-004 | Add Expense | Extremely large amount | Add form | Save the maximum and one over | ₹2,00,00,000 and ₹2,00,00,001 | Max accepted and displayed as ₹2,00,00,000; one over rejected with 400 | High | Edge Case |
| EXP-ADD-005 | Add Expense | More than 2 decimals | Add form | Type three decimals | `100.999` | UI limits input to 2 decimals (`100.99`); API call with `10099.9` rejected (must be integer paise) | High | Validation |
| EXP-ADD-006 | Add Expense | Rounding of paise | Add form | Enter `0.01` and `0.10` and `19.99` | values | Stored as 1, 10, 1999 paise; no floating-point drift (`0.1+0.2` style) in totals | High | Edge Case |
| EXP-ADD-007 | Add Expense | Very small amount | Add form | Enter ₹0.01 | `0.01` | Accepted; shows `₹0.01` | Low | Edge Case |
| EXP-ADD-008 | Add Expense | Empty amount | Add form | Leave blank, Save | blank | Clear validation message above Save; no API call | High | Validation |
| EXP-ADD-009 | Add Expense | No category selected | Add form | Clear category, Save | n/a | Validation message; no save | High | Validation |
| EXP-ADD-010 | Add Expense | Empty description (note is optional) | Add form | Save with blank note | blank | Saved with `note = null`. (There is no "expense name" field; note is optional. Confirm this matches the product intent) | Medium | Functional |
| EXP-ADD-011 | Add Expense | Note length | Add form | Save 200-char and 201-char notes | 200 / 201 chars | 200 accepted; 201 rejected by API (400) | Medium | Validation |
| EXP-ADD-012 | Add Expense | Long note display | Saved 200-char note | View in History and detail | 200 chars | Text wraps or truncates; no layout break on small phones | Medium | UI/UX |
| EXP-ADD-013 | Add Expense | Future date | Add form | Choose tomorrow and a date next year | future dates | No server rule blocks future dates. Verify behaviour and decide (see requirement gap G6). Month totals must still include them in the correct month | Medium | Edge Case |
| EXP-ADD-014 | Add Expense | Very old date | Add form | Choose 01-01-2000 | `2000-01-01` | Accepted; appears in the correct month/year only | Low | Edge Case |
| EXP-ADD-015 | Add Expense | Invalid date strings | API | POST bad dates | `2026-13-45`, `31-12-2026`, `2026-02-30` | 400 for format errors. For `2026-02-30` verify: regex passes, so check it does not store a wrong date or return 500 | High | Validation |
| EXP-ADD-016 | Add Expense | Leap-year date | Add form | Save `2028-02-29` and `2027-02-29` | dates | 2028 accepted; 2027 handled without 500 or silent shift to March | Medium | Edge Case |
| EXP-ADD-017 | Add Expense | Duplicate expense | Same expense exists | Save identical data twice, a minute apart | same data | Both saved (no duplicate detection; see gap G7). Totals count both | Medium | Edge Case |
| EXP-ADD-018 | Add Expense | Double-click Save | Add form | Tap Save twice quickly | valid data | Exactly one record: button disabled while saving and after success; popup shown once | Critical | Edge Case |
| EXP-ADD-019 | Add Expense | Internet disconnects while saving | Add form | Turn airplane mode on right after tapping Save | valid data | Clear error ("check your connection"); no false success; form data kept for retry; verify no half-saved record after reconnect | High | Negative |
| EXP-ADD-020 | Add Expense | Slow network | Throttle to Slow 3G | Save | valid data | "Saving..." state; completes; button stays disabled; retry does not duplicate | High | Performance |
| EXP-ADD-021 | Add Expense | API timeout | Server asleep (Render cold start) or delayed 45 s+ | Save | valid data | Timeout message after 45 s; connection banner shown on cold start; verify whether the server still saved it (check History before retrying) | High | Negative |
| EXP-ADD-022 | Add Expense | Server error 500 | Force an error (stop DB) | Save | valid data | "Something went wrong" message; form not cleared | High | Negative |
| EXP-ADD-023 | Add Expense | Refresh during submission (web) | Add form | Press F5 right after Save | valid data | Either saved once or not at all; no duplicate on reload; no blank screen | High | Edge Case |
| EXP-ADD-024 | Add Expense | Back during submission | Add form | Press Back while saving | valid data | No crash; record either saved or not, with History showing the truth | Medium | Edge Case |
| EXP-ADD-025 | Add Expense | Success popup content | Add form | Save | ₹1,250, Rent | Popup reads amount and category and "added"; OK returns to the previous screen | Medium | UI/UX |
| EXP-ADD-026 | Add Expense | Over-budget popup message | Rent budget ₹10,000, spent ₹9,000 | Save ₹2,000 Rent | 200000 paise | Popup includes "Heads up: Rent is now over budget by ₹1,000" | High | Functional |
| EXP-ADD-027 | Add Expense | Amount field live formatting | Add form | Type `1250000.5` | n/a | Shows `12,50,000.5` as typed (Indian grouping), 2 decimals max | Medium | UI/UX |
| EXP-ADD-028 | Add Expense | Non-numeric input | Add form | Type letters and symbols | `abc!@#` | Only digits and one dot kept | Medium | Validation |
| EXP-ADD-029 | Add Expense | Paste amount with symbols | Add form | Paste `₹ 1,25,000` | text | Cleaned to digits; saved as 12500000 paise | Medium | Edge Case |
| EXP-ADD-030 | Add Expense | Leading zeros | Add form | Type `00450` | n/a | Normalised to `450` | Low | Edge Case |
| EXP-ADD-031 | Add Expense | Category not in family | API | POST with another family's custom category id | foreign category id | 400 "Unknown category" | Critical | Security |
| EXP-ADD-032 | Add Expense | Mass-assignment | API | POST extra fields `userId`, `familyId` of another family | extra fields | Ignored: record stored under the caller's own user and family | Critical | Security |
| EXP-ADD-033 | Add Expense | Add without login | Logged out | POST `/expenses` | no token | 401 | Critical | Security |
| EXP-ADD-034 | Add Expense | Write rate limit | Logged in | 121 creates in 15 min | scripted | 429 after 120 | Low | Security |
| EXP-ADD-035 | Add Expense | Keyboard behaviour on mobile | Phone | Tap each field | n/a | Numeric keypad for amount; form scrolls so the focused field and Save stay visible; keyboard does not cover Save | Medium | UI/UX |
| EXP-ADD-036 | Add Expense | Same expense from two devices | Two sessions | Save the same entry on both at once | same data | Two records (no idempotency; gap G7) | Low | Edge Case |
| EXP-ADD-037 | Add Expense | Timezone near midnight (IST) | Phone in IST, 11:55 PM | Add expense dated today | today | Saved under the IST date the user sees, not the next/previous UTC day | High | Edge Case |

### 2.6 Edit and delete expense

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-EDT-001 | Edit Expense | Edit amount | Expense ₹500 exists | Change to ₹750 and Save | 75000 paise | Same record updated (same id); History, dashboard and category totals change by +₹250 | Critical | Functional |
| EXP-EDT-002 | Edit Expense | Edit category | Expense in Food | Move to Groceries | n/a | Food total drops, Groceries total rises by the same amount | High | Functional |
| EXP-EDT-003 | Edit Expense | Edit date into another month | Expense in Nov | Change date to Oct | `2026-10-15` | November total drops; October total rises; both dashboards correct | High | Functional |
| EXP-EDT-004 | Edit Expense | Edit payment mode clears saved card | Expense uses saved credit card | Change mode to CASH | CASH | Saved method link removed (null); no error | High | Functional |
| EXP-EDT-005 | Edit Expense | Edit with invalid values | Edit form | Save amount 0 / empty | 0 | Validation error; original record unchanged | High | Validation |
| EXP-EDT-006 | Edit Expense | Edit after budget calculation | Budget exceeded earlier | Reduce the amount so spend falls below budget | amount lowered | Over-budget flag disappears on dashboard and budget page; popup shows no warning | High | Functional |
| EXP-EDT-007 | Edit Expense | Two members edit the same expense | A1 and M1 both open an expense owned by M1 | Both change the amount; save in turn | 500 to 600 and 500 to 700 | Last write wins (no version check, so no conflict warning). Verify the final value is consistent and nothing breaks | High | Edge Case |
| EXP-EDT-008 | Edit Expense | Edit someone else's expense (member) | M2's expense | M1 PATCH | id | 403 | Critical | Permission |
| EXP-EDT-009 | Edit Expense | Another family's expense | X1's expense id | A1 PATCH | foreign id | 404 "Expense not found" (not 403, so existence is not revealed) | Critical | Security |
| EXP-EDT-010 | Edit Expense | Admin edit keeps the owner's saved card private | M1's expense with saved card | A1 edits amount | n/a | Succeeds; A1 never sees M1's card label; card link stays | High | Security |
| EXP-EDT-011 | Edit Expense | Edit after the member was removed | M1 removed | A1 edits M1's old expense | n/a | Allowed (admin); attribution remains M1 | Medium | Functional |
| EXP-EDT-012 | Edit Expense | Edit with a stale / deleted expense | Expense deleted on another device | Save the edit | old id | 404 "Expense not found"; clear message, no crash | Medium | Negative |
| EXP-EDT-013 | Edit Expense | Partial update | API | PATCH only `note` | note | Other fields unchanged | Medium | API |
| EXP-DEL-001 | Delete Expense | Delete with confirmation | Expense exists | Tap delete, confirm | n/a | Confirmation dialog first; on OK the row disappears; DB row deleted (hard delete) | Critical | Functional |
| EXP-DEL-002 | Delete Expense | Cancel delete | Expense exists | Tap delete, cancel | n/a | Nothing changes | High | Functional |
| EXP-DEL-003 | Delete Expense | Totals update | Budget and dashboard visible | Delete a ₹2,500 expense | n/a | Dashboard total, category total, member total and remaining budget all recalculate; deleted expense not counted anywhere | Critical | Database |
| EXP-DEL-004 | Delete Expense | Delete after budget exceeded | Category over budget | Delete the expense that caused it | n/a | Over-budget marker clears | High | Functional |
| EXP-DEL-005 | Delete Expense | Member deletes another's | M2's expense | M1 DELETE | id | 403 | Critical | Permission |
| EXP-DEL-006 | Delete Expense | Delete in another family | X1's expense | A1 DELETE | id | 404; record untouched | Critical | Security |
| EXP-DEL-007 | Delete Expense | Delete twice / stale | Deleted already | Delete again | id | 404, no crash | Medium | Negative |
| EXP-DEL-008 | Delete Expense | Double-tap delete | Expense exists | Tap confirm twice | n/a | One delete; second returns 404 gracefully (no error toast storm) | Medium | Edge Case |
| EXP-DEL-009 | Delete Expense | No undo / recovery | Expense deleted | Look for undo or trash | n/a | None (hard delete, P7). Raise as a gap (G8): accidental deletion is permanent | Medium | Functional |

### 2.7 Categories and custom categories

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-CAT-001 | Categories | Default categories present | New family | Open category list | n/a | 14 defaults exist: Food & Dining, Groceries, Rent & Housing, Electricity & Bills, Medical & Healthcare, Entertainment, Transport & Fuel, Education, Shopping, Travel, Insurance, EMI & Loans, Personal Expenses, Others | High | Functional |
| EXP-CAT-002 | Categories | Indian use-case coverage | Default list | Check each common category maps to a default | Groceries, Food, Rent, EMI, Fuel, Electricity, Mobile Recharge, Medical, Education, Shopping, Entertainment, Travel | All present **except** "Mobile Recharge" (no dedicated category; users must use Electricity & Bills or add custom). Log as gap G10 | Medium | Functional |
| EXP-CAT-003 | Categories | Add custom category | Any member | Add category | `Mobile Recharge` | 201; shows for every family member; usable in expenses and budgets | High | Functional |
| EXP-CAT-004 | Categories | Duplicate name (case-insensitive) | `Groceries` exists | Add `groceries` and `GROCERIES ` | variants | 409 "A category with that name already exists" | High | Validation |
| EXP-CAT-005 | Categories | Name length | None | Add 1, 2, 40, 41 chars | boundaries | 1 and 41 rejected; 2 and 40 accepted | Medium | Validation |
| EXP-CAT-006 | Categories | Long category name display | 40-char name | View in list, chart legend, expense row | 40 chars | Truncates or wraps; no overlap; chart legend readable | Medium | UI/UX |
| EXP-CAT-007 | Categories | Emoji / Hindi name | None | Add `किराना 🛒` | text | Saved and displayed correctly | Low | Edge Case |
| EXP-CAT-008 | Categories | Custom category isolation | Two families | Family A adds `Pet Care` | n/a | Family B does not see it; family B cannot use its id (400) | Critical | Security |
| EXP-CAT-009 | Categories | Delete unused custom category (admin) | Custom category with no expenses | Admin deletes | n/a | 204; its budgets also removed | Medium | Functional |
| EXP-CAT-010 | Categories | Delete category that has expenses | Custom category with expenses | Admin deletes | n/a | 409 "has expenses and cannot be deleted" | High | Negative |
| EXP-CAT-011 | Categories | Delete a default category | Default category | Admin tries delete | default id | 404 "Custom category not found"; defaults cannot be deleted | High | Permission |
| EXP-CAT-012 | Categories | Member deletes a custom category | M1 | DELETE | id | 403 | High | Permission |
| EXP-CAT-013 | Categories | Default seeding is idempotent | Restart API twice | Check `Category` table | n/a | Still exactly 14 defaults | Medium | Database |

### 2.8 Payment methods: CASH, UPI, card, bank transfer, saved methods

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-PAY-001 | Payment Modes | Cash expense | Add form | Choose Cash, Save | ₹200 | Saved with `CASH`; no saved-method field; filter "Cash" returns it | High | Functional |
| EXP-PAY-002 | Payment Modes | UPI expense | Add form | Choose UPI, Save | ₹350 | Saved with `UPI`; shows "UPI" label | High | Functional |
| EXP-PAY-003 | Payment Modes | Credit and debit card expense | Saved credit card exists | Choose Card + saved method | `HDFC Credit Card ••1234` | Saved with `CARD` and `paymentMethodId`; owner sees the card label | High | Functional |
| EXP-PAY-004 | Payment Modes | Bank transfer expense | Saved bank account exists | Choose Bank Transfer + account | n/a | Saved; label shows only last 4 digits | High | Functional |
| EXP-PAY-005 | Payment Modes | Saved method with CASH / UPI | API | POST CASH with a `paymentMethodId` | id | 400 "Only card and bank transfer expenses can use a saved payment method" | High | Validation |
| EXP-PAY-006 | Payment Modes | Wrong kind of saved method | Saved bank account | Use it with `CARD` | id | 400 "not a card" | High | Validation |
| EXP-PAY-007 | Payment Modes | Someone else's saved card | M1 has a card | A1 uses M1's card id on their own expense | M1 card id | 400 "not available" (same answer as missing) | Critical | Security |
| EXP-PAY-008 | Payment Modes | Card label privacy | M1 expense with saved card | A1 and M2 view the expense | n/a | They see "Card" only; no nickname, last 4 or id | Critical | Security |
| EXP-PAY-009 | Payment Modes | Invalid payment mode value | API | POST `CHEQUE` | `CHEQUE` | 400 | Medium | Validation |
| EXP-PAY-010 | Payment Modes | Saved UPI IDs | Payment methods screen | Try to save a UPI ID | `name@okhdfc` | **Not possible** (P3): only CARD and BANK are accepted; API returns 400. Log as gap G3 | Medium | Functional |
| EXP-PAY-011 | Saved Methods | Save a card (last 4 only) | Logged in | Add card | `HDFC Credit Card`, Credit, `1234` | 201; masked `•••• •••• •••• 1234`; first card becomes default | High | Functional |
| EXP-PAY-012 | Saved Methods | Full card number rejected | API | POST with `cardNumber`, `cvv`, `pin` | extra fields | 400 (strict schema rejects unknown fields); nothing stored | Critical | Security |
| EXP-PAY-013 | Saved Methods | Card last-4 validation | Form | Enter `12`, `12345`, `12ab` | bad values | 400 "Enter exactly the last 4 digits" | High | Validation |
| EXP-PAY-014 | Saved Methods | Save a bank account | Logged in | Enter number twice | `123456789012` | 201; stored encrypted (`v1:...`); response only shows last 4 | High | Functional |
| EXP-PAY-015 | Saved Methods | Bank number mismatch | Form | Enter different confirm | `123456789012` vs `123456789013` | 400 "Account numbers do not match" | High | Validation |
| EXP-PAY-016 | Saved Methods | Bank number length | Form | Enter 8 and 19 digits; enter with spaces/hyphens | boundaries | 8 and 19 rejected; 9 to 18 accepted; spaces and hyphens stripped | Medium | Edge Case |
| EXP-PAY-017 | Saved Methods | Duplicate card / account | One saved | Save the same again | same data | 409 | Medium | Negative |
| EXP-PAY-018 | Saved Methods | Reveal needs password | Bank account saved | Reveal with wrong, then right password | passwords | Wrong gives an error; right shows the full number once; rate limit 10 per 15 min | Critical | Security |
| EXP-PAY-019 | Saved Methods | Encryption at rest | DB access | Inspect `accountNumberEnc` | n/a | Ciphertext only; no digits visible; changing the key makes decryption fail safely | High | Database |
| EXP-PAY-020 | Saved Methods | Default method rules | Two cards | Set the second as default | n/a | Exactly one default per type; first loses default | Medium | Database |
| EXP-PAY-021 | Saved Methods | Delete is soft | Card used by old expenses | Delete card | n/a | Card disappears from the list; old expenses still show the label with "(removed)"; account number wiped | High | Database |
| EXP-PAY-022 | Saved Methods | Another user's saved method | M1's method id | A1 PATCH/DELETE/reveal | id | 404 for every action (even admin) | Critical | Security |

### 2.9 History, search, filters, date range

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-HIS-001 | History | Default list | Expenses exist | Open Expenses | n/a | Newest first (date desc, then created desc); total and count match the list | High | Functional |
| EXP-HIS-002 | History | Pagination | 120 expenses | Page through with limit 50 | `page=1..3`, `limit=50` | `totalPages=3`; no duplicates or gaps across pages; last page has 20 | High | API |
| EXP-HIS-003 | History | Limit boundaries | API | `limit=0`, `201`, `-1`, `abc`; `page=0` | bad values | 400 for each; `limit=200` accepted | Medium | Validation |
| EXP-HIS-004 | Search | Search by note | Notes exist | Search `vegetable` and `VEGETABLE` | text | Both match (case-insensitive) | High | Functional |
| EXP-HIS-005 | Search | Search by category name or amount | Expense in Rent, ₹5,000 | Search `Rent` and `5000` | text | Returns nothing unless the note contains it (P1). Log as gap | Medium | Functional |
| EXP-HIS-006 | Search | No results | None | Search `zzzz` | text | Friendly empty state; total shows ₹0 | Medium | UI/UX |
| EXP-HIS-007 | Search | Special characters | None | Search `%`, `_`, `'`, `"` | symbols | No error; `%` is not treated as a wildcard that returns everything unexpectedly; no SQL error | High | Security |
| EXP-HIS-008 | Search | Search length | None | 100 and 101 chars | text | 100 ok; 101 gets 400 | Low | Validation |
| EXP-HIS-009 | Filters | By category | Mixed expenses | Filter Groceries | category id | Only Groceries; total equals their sum | High | Functional |
| EXP-HIS-010 | Filters | By member | Two members | Filter M1 | user id | Only M1's expenses; removed members' old expenses still filterable | Medium | Functional |
| EXP-HIS-011 | Filters | By payment mode | Mixed modes | Filter UPI | UPI | Only UPI | High | Functional |
| EXP-HIS-012 | Filters | Combined filters | Mixed data | Category + member + mode + search | combo | Intersection only; correct total and count | High | Functional |
| EXP-HIS-013 | Filters | Clear filters | Filters applied | Clear | n/a | Full list returns | Medium | UI/UX |
| EXP-HIS-014 | Date range | From and to inclusive | Expenses on 1st, 15th, 30th | Range 01 to 30 | dates | Both ends inclusive | High | Edge Case |
| EXP-HIS-015 | Date range | From later than To | None | From `2026-11-30`, To `2026-11-01` | dates | Empty result or validation message, no error | Medium | Negative |
| EXP-HIS-016 | Date range | Month boundary | Expense dated 30 Nov and 1 Dec | Filter November and December | n/a | 30 Nov only in November; 1 Dec only in December (UTC date, no shifting) | High | Edge Case |
| EXP-HIS-017 | Date range | Year boundary | Expenses 31 Dec and 1 Jan | Filter each month | n/a | Correct split across the year boundary; previous-month comparison for January uses December of the previous year | High | Edge Case |
| EXP-HIS-018 | Date range | Leap day | Expense on 29 Feb 2028 | Filter February 2028 | n/a | Included; February 2027 has 28 days only | Medium | Edge Case |
| EXP-HIS-019 | Date range | Invalid dates in the query | API | `from=abc`, `month=2026-13` | bad values | 400 | Medium | Validation |
| EXP-HIS-020 | Sort | Sort by amount asc / desc | Mixed amounts | Sort | `sortBy=amount` | Ordered correctly; ties ordered by date desc | Medium | Functional |
| EXP-HIS-021 | History | Group by family only | Two families | Compare lists | n/a | Each family sees only its own records, even with guessed ids or query tricks | Critical | Security |
| EXP-HIS-022 | History | Thousands of records | 10,000 expenses seeded | Open History, filter, sort | seed data | First page loads in a few seconds; scrolling smooth; memory stable; pagination works; totals correct | High | Performance |
| EXP-HIS-023 | History | Empty family | New family, no expenses | Open History | n/a | Empty state with a prompt to add the first expense; total ₹0 | Medium | UI/UX |
| EXP-HIS-024 | History | Cold-start behaviour | Server idle for 15+ min (Render) | Open History | n/a | Loading indicator and slow-connection banner; loads after ~30 s without an error screen | Medium | Performance |
### 2.10 Income

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-INC-001 | Income | Add salary | In a family | Add income | SALARY, ₹50,000, Nov 2026 | 201; shown in month; included in dashboard income | High | Functional |
| EXP-INC-002 | Income | Income for another member | A1 and M1 | A1 records income for M1 | `userId=M1` | `userId` = M1 (earner), `createdById` = A1 | Medium | Functional |
| EXP-INC-003 | Income | Earner outside the family | A1 | Record income for a user in another family | foreign user id | 400 "That person is not in your family" | High | Security |
| EXP-INC-004 | Income | Invalid amount / month | Form | Amount 0, negative, over ₹2 crore; month `2026-13` | bad values | 400 each | High | Validation |
| EXP-INC-005 | Income | Edit and delete rights | Income by M1 | M2 tries to edit; admin and earner edit | n/a | M2 gets 403; admin and earner allowed | High | Permission |
| EXP-INC-006 | Income | Delete shows what is being deleted | Income exists | Delete from the UI | n/a | Dialog names the entry and amount; "cannot be undone"; totals update | Medium | UI/UX |
| EXP-INC-007 | Income | Month query validation | API | `GET /income?month=garbage` | `garbage` | Expected 400; the route does not validate `month`, so **verify it does not return 500** | Medium | Validation |

### 2.11 Monthly budget, category budget, alerts

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-BUD-001 | Budget | Set total monthly budget | A1 | Save total | ₹50,000 for 2026-11 | Stored; Budget page and Dashboard show ₹50,000 | Critical | Functional |
| EXP-BUD-002 | Budget | Total budget calculation (reference case) | Budget ₹50,000 | Add expenses ₹12,500, ₹5,000, ₹2,500 | 1250000, 500000, 250000 paise | Total expense = **₹20,000**; remaining budget = **₹30,000** on Dashboard and Budget page | Critical | Functional |
| EXP-BUD-003 | Budget | Category budgets | A1 | Set Groceries ₹8,000, Rent ₹15,000 | values | Each category shows budget, spent, remaining | High | Functional |
| EXP-BUD-004 | Budget | No total set: sum of category budgets used | Only category budgets set (8,000 + 15,000) | View Dashboard | n/a | Effective total = ₹23,000, labelled "Sum of category budgets"; remaining = 23,000 minus spend | High | Functional |
| EXP-BUD-005 | Budget | Explicit total wins over the sum | Total ₹40,000 and categories 23,000 | View Dashboard | n/a | Total shown is ₹40,000 | High | Functional |
| EXP-BUD-006 | Budget | Nothing set | No budgets | View Dashboard | n/a | "Not set"; remaining budget empty (not ₹0 or negative) | Medium | UI/UX |
| EXP-BUD-007 | Budget | Zero clears a budget | Category budget set | Save 0 | 0 | Budget row removed; no ₹0 row left | Medium | Functional |
| EXP-BUD-008 | Budget | Budget is per month | Budgets set for Nov | View Dec | n/a | December shows no budget; November unaffected | High | Functional |
| EXP-BUD-009 | Budget | Member cannot edit budgets | M1 | PUT `/budgets` | any | 403; the UI is read-only for members | Critical | Permission |
| EXP-BUD-010 | Budget | Invalid values | API | Negative, over ₹2 crore, decimals in paise, bad month, unknown category | bad values | 400 each; foreign category id gives 400 "Unknown category" | High | Validation |
| EXP-BUD-011 | Budget | Save is atomic | API | Send a valid category then an invalid one | mixed | Nothing partially saved (transaction) or the whole request rejected before any write | Medium | Database |
| EXP-BUD-012 | Budget | Remaining equals budget minus spend (rounding) | Budget ₹10,000.50 | Add ₹3,333.33 three times | 333333 paise x3 | Spent ₹9,999.99; remaining ₹0.51 exactly | High | Edge Case |
| EXP-BUD-013 | Budget | Budget exactly reached | Budget ₹5,000 | Spend ₹5,000 | n/a | Not "over" (over only when spend is strictly greater); remaining ₹0; near-budget (100%) flagged | High | Edge Case |
| EXP-BUD-014 | Budget | One paisa over | Budget ₹5,000 | Spend ₹5,000.01 | 500001 | Marked over by ₹0.01 | Medium | Edge Case |
| EXP-ALR-001 | Budget Alert | Over-budget alert at save | Category budget ₹10,000, spent ₹9,500 | Add ₹1,000 | n/a | Save response includes alert; popup says over by ₹500 | High | Functional |
| EXP-ALR-002 | Budget Alert | Near-budget list (>=80%) | Budget ₹10,000, spent ₹8,000 | Open Dashboard | n/a | Category listed under near-budget with remaining ₹2,000 and 80% | High | Functional |
| EXP-ALR-003 | Budget Alert | Over-budget list | Spent ₹12,000 | Open Dashboard | n/a | Listed with percent 120 and over-by ₹2,000 | High | Functional |
| EXP-ALR-004 | Budget Alert | Total budget exceeded | Total ₹20,000, spent ₹22,000, no category budgets | Add expense | n/a | No save-time alert for the *total* budget (P2). Verify that the dashboard clearly shows negative remaining; log gap | High | Functional |
| EXP-ALR-005 | Budget Alert | Alert uses the expense's month | Budget in Oct; expense dated Oct | Add expense dated Oct while viewing Nov | date | Alert is calculated for October, not the current month | Medium | Edge Case |
| EXP-ALR-006 | Budget Alert | Alert after edit | Expense edited to a bigger amount | Save | n/a | Alert recalculated using the new total | Medium | Functional |
| EXP-ALR-007 | Budget Alert | Alert colours | Dashboard, Budget screens | Check bars | 79%, 80%, 100%, 101% | Normal below 80%; amber from 80%; red when over; never colour-only (text also says it) | Low | UI/UX |

### 2.12 Dashboard, summary, reports and charts

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-DSH-001 | Dashboard | Empty dashboard | New family | Open Dashboard | n/a | Zero values (₹0), empty charts replaced by friendly messages; no `NaN`, no divide-by-zero | High | Edge Case |
| EXP-DSH-002 | Dashboard | Totals match records | 15 known expenses | Add up by hand; compare | n/a | Dashboard total = sum of list = DB `SUM(amountPaise)` for the month | Critical | Database |
| EXP-DSH-003 | Dashboard | Income, savings, savings rate | Income ₹60,000; expenses ₹45,000 | Open Dashboard | n/a | Savings ₹15,000; savings rate 25.0%; income 0 gives rate 0 (no divide-by-zero) | High | Functional |
| EXP-DSH-004 | Dashboard | Spent more than income | Income ₹10,000; expenses ₹12,000 | Open Dashboard | n/a | Negative remaining shown clearly (`-₹2,000` style); savings rate negative; styling signals a deficit | High | Edge Case |
| EXP-DSH-005 | Dashboard | Previous-month comparison | Oct ₹20,000; Nov ₹25,000 | View November | n/a | Change +₹5,000, +25%; if last month is zero, percent is blank, not infinity | High | Functional |
| EXP-DSH-006 | Dashboard | January compares with December | Dec of previous year has data | View January | n/a | Previous month = December of the previous year | Medium | Edge Case |
| EXP-DSH-007 | Dashboard | Recent expenses | 8 expenses | View | n/a | Shows the latest 5 only, correct order | Low | Functional |
| EXP-DSH-008 | Dashboard | Month navigation | Several months of data | Move back and forward | n/a | Each month shows its own totals; cannot go to nonsense months | Medium | Functional |
| EXP-DSH-009 | Dashboard | Tap-through | Dashboard | Tap a category / member | n/a | History opens pre-filtered with the correct month and filter | Medium | Functional |
| EXP-DSH-010 | Dashboard | Live refresh | Two devices | Add an expense on device A | n/a | Device B shows it after refresh or within the refetch interval; no stale totals | Medium | Integration |
| EXP-SUM-001 | Monthly Summary | Category-wise spending | Known data | Open Reports | Groceries ₹4,000, Rent ₹15,000 | Each category total equals the sum of its expenses; categories sorted by spend; sum of categories equals month total | Critical | Database |
| EXP-SUM-002 | Family Summary | Member-wise spending | Two members | Open Reports | n/a | Each member's total correct; removed member's past spend still counted in the family total | High | Database |
| EXP-SUM-003 | Summary | Deleted expense not counted | Delete one | Re-open Reports | n/a | All totals drop by that amount | Critical | Database |
| EXP-SUM-004 | Summary | Edited expense reflected | Edit amount | Re-open Reports | n/a | Totals use the new amount | High | Database |
| EXP-SUM-005 | Summary | Month boundary timing | Expense dated 1st of month | Check both months | `2026-11-01` | Counted in November only | High | Edge Case |
| EXP-SUM-006 | Summary | Month defaults in IST | Between 00:00 and 05:30 IST on the 1st | Open Dashboard without choosing a month | n/a | Month shown should be the IST month. The API defaults to the UTC month (P9); verify and report. Clients pass the month explicitly, so confirm they do | High | Edge Case |
| EXP-SUM-007 | Summary | Invalid month in the query | API | `/summary?month=2026-13` | bad | 400 | Medium | Validation |
| EXP-SUM-008 | Summary | Unknown family or category | Category deleted later | Open Reports | n/a | Shows "Unknown" label for orphaned category ids, no crash | Low | Edge Case |
| EXP-REP-001 | Reports | Pie / bar chart accuracy | Known data | Compare chart slices and numbers | n/a | Slice percentages add to 100; labels match numbers | High | Functional |
| EXP-REP-002 | Reports | Many categories | 14+ categories with spend | View chart | n/a | Colours are distinct (18-colour palette); neighbouring slices never share a colour; legend readable | Medium | UI/UX |
| EXP-REP-003 | Reports | Single category / zero total | One category or no data | View chart | n/a | Single full slice or an empty state; no broken ring | Medium | Edge Case |
| EXP-REP-004 | Reports | Chart readability on small screens | 320 px wide phone | View | n/a | Labels do not overlap; amounts use ₹ and Indian grouping | Medium | UI/UX |
| EXP-REP-005 | Reports | Accessibility summary | Screen reader on | Focus a chart | n/a | Reads a text summary ("Groceries, 4,000 rupees, 20 percent") | Low | UI/UX |
| EXP-REP-006 | Reports | Very large numbers in charts | Spend ₹1,50,00,000 | View | n/a | Axis and labels shorten or wrap; no clipping | Medium | Edge Case |

### 2.13 India-specific: ₹ and number formatting, dates

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-INR-001 | INR Format | Indian digit grouping | Expenses of various sizes | Check list, dashboard, charts | 999; 1,000; 12,345; 1,00,000; 12,34,567; 1,00,00,000 paise-based | Displayed `₹999`, `₹1,000`, `₹12,345`, `₹1,00,000`, `₹12,34,567`, `₹1,00,00,000` (lakh/crore style, not 100,000) | Critical | UI/UX |
| EXP-INR-002 | INR Format | Decimals | Amounts with paise | Check display | 45050, 45000, 5 paise | `₹450.50`, `₹450` (whole rupees without `.00`), `₹0.05` | High | UI/UX |
| EXP-INR-003 | INR Format | ₹ symbol everywhere | All screens | Walk through each screen incl. charts, popups, emails | n/a | ₹ shown (no `Rs`, `INR` or `$`); glyph renders on all fonts and Android/iOS | High | UI/UX |
| EXP-INR-004 | INR Format | Amount input grouping | Add form | Type `1250000.5` | n/a | `12,50,000.5` live; cursor does not jump; stored value matches | Medium | UI/UX |
| EXP-INR-005 | INR Format | Maximum digits in input | Add form | Type 11+ digits | `12345678901` | Input limited to 10 integer digits; API cap is ₹2 crore, so a value like 9,99,99,99,999 is rejected with a clear message | Medium | Edge Case |
| EXP-INR-006 | INR Format | Phone locale differs | Phone set to US English or UK | Open the app | n/a | Still shows Indian grouping (fixed `en-IN`); dates correct | Medium | Cross-platform |
| EXP-INR-007 | Dates | Date display | Expenses on various days | Check list and pickers | `2026-11-05` | Shown as `05 Nov` (en-IN); month label `November 2026`; no US `11/05` ambiguity | Medium | UI/UX |
| EXP-INR-008 | Dates | IST at midnight | Phone in IST | Add expense at 00:10 IST | today | Dated today (IST), not yesterday; History and daily grouping agree | High | Edge Case |
| EXP-INR-009 | Dates | Phone in another timezone | Phone set to UTC-8 | Add and view | n/a | Date remains the one chosen; no off-by-one day when reopening | Medium | Edge Case |
| EXP-INR-010 | Dates | Financial year view | Data from Apr to Mar | Look for FY (April to March) summary | n/a | **No financial-year filter exists** (gap G11); month and date-range only | Low | Functional |
| EXP-INR-011 | Indian categories | Typical Indian expenses | Create one per category | Add: Groceries, Food, Rent, EMI, Fuel, Electricity, Medical, Education, Shopping, Entertainment, Travel | ₹1,200 to ₹25,000 | All saved and reported correctly; see EXP-CAT-002 for Mobile Recharge | Medium | Functional |
| EXP-INR-012 | Indian use | UPI, cash, card, bank in one month | Mixed modes | Filter each | n/a | Each mode's total correct; no mode shown as `undefined` | Medium | Functional |

### 2.14 Data integrity (UI to API to database)

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-DB-001 | Data Integrity | UI to DB match on save | DB access | Add ₹1,234.56 in the UI; query `Expense` | 123456 paise | One row; `amountPaise=123456`, `familyId` and `userId` correct, `date` as chosen, `paymentMethod` as chosen | Critical | Database |
| EXP-DB-002 | Data Integrity | Edit updates the right row | Two similar expenses | Edit one | n/a | Only that `id` changes; `updatedAt` changes; the other row is untouched | Critical | Database |
| EXP-DB-003 | Data Integrity | Delete removes the row | Expense exists | Delete | n/a | Row gone (hard delete); no orphan links; saved card link unaffected | High | Database |
| EXP-DB-004 | Data Integrity | Dashboard equals the database | Known month | Compare dashboard with `SUM` query | n/a | Exact match for total, per category, per member | Critical | Database |
| EXP-DB-005 | Data Integrity | Integer paise end to end | Many `0.01` expenses | Add 100 x ₹0.01 | n/a | Total exactly ₹1.00 (no float drift) | High | Database |
| EXP-DB-006 | Data Integrity | Category with expenses cannot vanish | Custom category used | Delete via API | n/a | 409; foreign key intact | High | Database |
| EXP-DB-007 | Data Integrity | Saved method belongs to the expense owner | DB access | Try to insert an expense that points to another user's saved method | SQL insert | Rejected by the composite foreign key | High | Database |
| EXP-DB-008 | Data Integrity | Soft-deleted payment method | Delete a card used by expenses | Inspect | n/a | `deletedAt` set; `accountNumberEnc` wiped; expenses keep `paymentMethodId` | High | Database |
| EXP-DB-009 | Data Integrity | Family cascade | Test DB | Delete a family | n/a | Its members, invites, categories, expenses, incomes and budgets are removed; other families unaffected | Medium | Database |
| EXP-DB-010 | Data Integrity | One active family per user | DB access | Try to create two active memberships | n/a | API blocks (409); verify there is also a database guard or note the race risk | Medium | Database |
| EXP-DB-011 | Data Integrity | Concurrent saves | Two clients | Save 20 expenses in parallel | scripted | 20 rows; totals exact | Medium | Performance |
| EXP-DB-012 | Data Integrity | Budget uniqueness | DB access | Save the same month/category budget twice | n/a | One row per (family, month, category); no duplicates (the code replaces rows, but there is no unique index, so check under concurrency) | Medium | Database |
| EXP-DB-013 | Data Integrity | Deleted user's data | Ops script `user:delete` | Delete a user with expenses | n/a | Behaviour matches the script's documented rules; no dangling references | Medium | Database |
| EXP-DB-014 | Data Integrity | Backup and restore | Neon project | Restore a point in time into a branch | n/a | App works against the restored branch; counts match | Medium | Database |

### 2.15 Security and privacy

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-SEC-001 | Security | Read another family's expense by id | X1's expense id | A1 GET `/expenses/:id` | foreign id | 404, never 200 | Critical | Security |
| EXP-SEC-002 | Security | Family data isolation, all routes | Two families | Using A1's token, call each list route with X1's ids in query | `userId`, `categoryId` of X1 | Only A1's family data; unknown filters return empty | Critical | Security |
| EXP-SEC-003 | Security | Cross-family income and budget | X1 data | A1 PATCH/DELETE X1's income id | id | 404 | Critical | Security |
| EXP-SEC-004 | Security | Unauthorized access | No token | Call every protected route | n/a | 401 | Critical | Security |
| EXP-SEC-005 | Security | Member cannot see private card data of others | M1 card; admin views | Check `/expenses`, `/family` JSON | n/a | No nickname, last 4, id or encrypted value of other users | Critical | Security |
| EXP-SEC-006 | Security | Sensitive data in responses and logs | Dev tools / server logs | Check network and logs | n/a | No password hash, reset code, invite token, full account number or JWT in logs or error bodies | High | Security |
| EXP-SEC-007 | Security | SQL injection | API | Inject in search, filters, note | `' OR 1=1 --` | Treated as data; no extra rows; no 500 | Critical | Security |
| EXP-SEC-008 | Security | XSS | Web | Save notes, names, categories with `<img src=x onerror=...>` | payloads | Rendered as text everywhere (web, email templates, mobile); no script runs | Critical | Security |
| EXP-SEC-009 | Security | Oversized body | API | POST over 100 KB JSON | big body | 413; server stays up | Medium | Security |
| EXP-SEC-010 | Security | Rate limits present | API | Hit login, accept invite, reveal, writes | scripted | 429 at the documented limits (30/15 min login, 30 accept, 20 reset, 10 reveal, 120 writes) | Medium | Security |
| EXP-SEC-011 | Security | Security headers | Live API | Inspect response headers | n/a | Helmet headers present; no `X-Powered-By` | Low | Security |
| EXP-SEC-012 | Security | HTTPS only | Production | Open `http://` API / web | n/a | Redirect to HTTPS or refused; mobile release build never calls cleartext HTTP | High | Security |
| EXP-SEC-013 | Security | Token storage | Phone | Inspect storage | n/a | Mobile token in secure storage (not plain AsyncStorage); web token handling reviewed for XSS exposure | High | Security |
| EXP-SEC-014 | Security | Password strength | Register | Use `12345678`, `password` | weak | Currently only length is enforced; log as gap (no complexity or breach check) | Low | Security |
| EXP-SEC-015 | Security | Email verification | Register | Use someone else's email | other@example.com | Account created without proof of ownership (gap G12); an attacker can pre-register an email and later block that person | Medium | Security |
| EXP-SEC-016 | Security | Invite email hijack | Invite sent | Register a new account with the invited email before the real person | invited email | The invite binds to the email address, so whoever controls that account can accept. Confirms the need for email verification (G12) | Medium | Security |
| EXP-SEC-017 | Security | Error messages | API | Force 500s and 404s | n/a | Generic messages; no stack traces | Medium | Security |
| EXP-SEC-018 | Security | Secrets in the repo and APK | Source and build | Search for `.env`, keys, JWT secret | n/a | No secrets committed; only `EXPO_PUBLIC_API_URL` is baked into the app | High | Security |
| EXP-SEC-019 | Security | JWT secret strength | Production env | Check `JWT_SECRET` | n/a | Long random value; server refuses to start with a missing or default secret | High | Security |
| EXP-SEC-020 | Security | Account deletion and data erasure | Settings | Look for delete-account | n/a | **Missing in the app** (only an ops script). Gap G9 (privacy compliance) | Medium | Functional |

### 2.16 Settings, notifications, offline

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-SET-001 | Settings | Settings screen content | Logged in | Open Settings | n/a | Profile, password, saved payment methods, log out (web: install-app panel) work and save | Medium | Functional |
| EXP-SET-002 | Settings | Install as PWA | Web, Chrome/Edge | Use Install app | n/a | Installs with the correct icon and name; opens standalone | Medium | Functional |
| EXP-SET-003 | Settings | iPhone Add to Home Screen | Safari on iPhone | Follow the on-screen steps | n/a | Home-screen icon and standalone view work | Medium | Cross-platform |
| EXP-SET-004 | Notifications | Notifications | Settings | Look for notification options | n/a | **None implemented** (gap G5). Only in-screen alerts exist | Medium | Functional |
| EXP-SET-005 | Offline | No internet on open | Airplane mode | Open the app | n/a | Clear offline message; no blank screen; no crash | High | Negative |
| EXP-SET-006 | Offline | Connection returns | Offline then online | Reconnect and pull to refresh | n/a | Data loads; banner clears | Medium | Functional |
| EXP-SET-007 | Error handling | Unexpected UI error | Force a render error | Trigger | n/a | Error boundary screen with a way to retry; the app does not exit | Medium | Negative |

### 2.17 UI/UX, responsive and cross-platform

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-UI-001 | Responsive | Phone, tablet and desktop layouts | Browser devtools | View 360x640, 768x1024, 1440x900 | n/a | No horizontal scroll; tap targets at least 44 px; content readable | High | UI/UX |
| EXP-UI-002 | Responsive | Small phone (320 px / 5-inch) | Phone | Walk through all screens | n/a | Nothing clipped; Save button reachable | High | UI/UX |
| EXP-UI-003 | Responsive | Rotation | Phone | Rotate on Add Expense | n/a | Layout adapts; entered data kept (or app is portrait-locked consistently) | Low | UI/UX |
| EXP-UI-004 | Safe areas | Tab bar vs system bars | Android gesture nav; iPhone with home indicator | View bottom tabs | n/a | Tab bar clears the gesture bar and home indicator; status bar text not overlapped by scrolled content | High | UI/UX |
| EXP-UI-005 | Validation messages | Error text placement | Add form | Trigger each error | n/a | Message shown near Save, readable, disappears once corrected, not stale | Medium | UI/UX |
| EXP-UI-006 | States | Loading, empty, error, success | All lists | Trigger each state | n/a | Each exists and is clear; spinners never loop forever | Medium | UI/UX |
| EXP-UI-007 | Dialogs | Confirmation before destructive action | Delete expense, income, category, member | Trigger | n/a | Confirmation always shown; wording names the item | High | UI/UX |
| EXP-UI-008 | Long text | Long names and notes | 80-char name, 200-char note, 40-char category | View in lists, cards, headers | long text | Wraps or truncates with ellipsis; no overflow | Medium | UI/UX |
| EXP-UI-009 | Keyboard | Mobile keyboard | Phone | Open each form | n/a | Right keyboard type (numeric/email); next/done keys; no covered fields | Medium | UI/UX |
| EXP-UI-010 | Accessibility | Screen reader | TalkBack / VoiceOver | Walk the main flows | n/a | Buttons and fields labelled; charts have text summaries; errors announced | Medium | UI/UX |
| EXP-UI-011 | Accessibility | Contrast and text scaling | System font 150% | View screens | n/a | Text readable (WCAG AA contrast); layout survives large text | Medium | UI/UX |
| EXP-UI-012 | Accessibility | Colour not the only signal | Budget bars | View in grayscale | n/a | Over/near budget also stated in words | Low | UI/UX |
| EXP-UI-013 | Cross-platform | Web and Android parity | Same account | Compare every screen and number | n/a | Same totals, same wording for equivalent features | High | Cross-platform |
| EXP-UI-014 | Cross-platform | iOS parity | iPhone with Expo Go (or TestFlight build) | Walk the flows | n/a | Same behaviour as Android; date picker, keyboard, safe areas OK | High | Cross-platform |
| EXP-UI-015 | Cross-platform | Browsers | Chrome, Edge, Firefox, Safari | Run smoke test | n/a | Login, add expense, dashboard work in each | High | Cross-platform |
| EXP-UI-016 | Cross-platform | Android versions and devices | Android 10 to latest, small and large screens | Install APK and run smoke test | n/a | Installs and runs; no crashes at launch; icon and splash correct | High | Cross-platform |
| EXP-UI-017 | Cross-platform | Release API fallback | Release APK, no env var | Install a release build | n/a | Talks to the live API, not `10.0.2.2`; cold start handled | Critical | Cross-platform |
| EXP-UI-018 | Performance | Cold start time | App closed | Launch | n/a | Splash then login or dashboard within a few seconds on a mid-range phone (plus server wake time) | Medium | Performance |
| EXP-UI-019 | Performance | Large lists scrolling | 5,000 expenses loaded by paging | Scroll History | n/a | No jank; memory stable | Medium | Performance |

---

## 3. Test cases for MISSING features (status: BLOCKED until built)

These features were requested in the QA brief but **do not exist in the code**. The cases below are ready for when they are built. Do not mark them as "failed" today; mark them **Not implemented**.

| Test Case ID | Module | Scenario | Preconditions | Test Steps | Test Data | Expected Result | Priority | Type |
|---|---|---|---|---|---|---|---|---|
| EXP-REC-001 | Recurring Expenses (BLOCKED) | Create a monthly recurring expense | Feature built | Create rent ₹15,000 repeating on the 1st | rent, monthly | One expense generated per month on the due date | High | Functional |
| EXP-REC-002 | Recurring Expenses (BLOCKED) | Not created twice | Scheduler restarts or runs twice the same day | Run the job twice | same day | Exactly one expense per period (idempotent) | Critical | Edge Case |
| EXP-REC-003 | Recurring Expenses (BLOCKED) | Day 31 and February | Recurring on the 31st | Run in a 30-day month and in February | 31st | Falls on the last day of the month; leap year handled (29 Feb 2028) | High | Edge Case |
| EXP-REC-004 | Recurring Expenses (BLOCKED) | Stop, pause and edit | Recurring exists | Pause, then edit amount | n/a | Future items follow the new rule; past items are unchanged | Medium | Functional |
| EXP-REC-005 | Recurring Expenses (BLOCKED) | Member removed | Recurring set by M1 | Admin removes M1 | n/a | Behaviour defined (continues under admin or stops); no orphaned job | Medium | Edge Case |
| EXP-REC-006 | Recurring Expenses (BLOCKED) | Year boundary | Recurring on 31 Dec | Run across the year end | n/a | January entry has the correct year and month | Medium | Edge Case |
| EXP-SPL-001 | Split Expenses (BLOCKED) | Equal split between members | Feature built | Split ₹1,000 among 3 members | 100000 paise | Shares sum exactly to ₹1,000.00 (e.g. 333.34 + 333.33 + 333.33); no paise lost | Critical | Functional |
| EXP-SPL-002 | Split Expenses (BLOCKED) | Unequal and percentage split | Feature built | Split 60/40 and by custom amounts | n/a | Totals match the original; invalid totals rejected | High | Validation |
| EXP-SPL-003 | Split Expenses (BLOCKED) | Split with a removed member | Feature built | Include a removed member | n/a | Rejected or handled with a clear message | Medium | Negative |
| EXP-SPL-004 | Split Expenses (BLOCKED) | Edit and delete a split expense | Split exists | Edit amount; delete | n/a | All shares update or remove together; dashboards stay correct | High | Data Integrity |
| EXP-SPL-005 | Split Expenses (BLOCKED) | Family totals not double counted | Split exists | Check dashboard | n/a | Family total counts the expense once, per-member views count each share once | Critical | Database |
| EXP-EXPT-001 | Export (BLOCKED) | Export a month to CSV | Feature built | Export November | n/a | File opens in Excel; columns correct; `₹` and Hindi text readable (UTF-8 with BOM); amounts numeric, not text | High | Functional |
| EXP-EXPT-002 | Export (BLOCKED) | Export respects filters and role | Filters applied; member role | Export | n/a | Only the filtered rows; members cannot export other families' data; private card labels not included for others | Critical | Security |
| EXP-EXPT-003 | Export (BLOCKED) | CSV formula injection | Note starts with `=`, `+`, `-`, `@` | Export and open in Excel | `=HYPERLINK(...)` | Cell is neutralised (prefixed) and does not execute | High | Security |
| EXP-EXPT-004 | Export (BLOCKED) | Large export | 50,000 rows | Export | n/a | Completes without timing out; correct row count | Medium | Performance |
| EXP-NTF-001 | Notifications (BLOCKED) | Budget alert notification | Feature built | Cross 80% and 100% of a category budget | n/a | One alert per threshold per month; not repeated on every expense | High | Functional |
| EXP-NTF-002 | Notifications (BLOCKED) | Permissions and opt-out | Feature built | Deny the OS permission; turn off in Settings | n/a | No crash; setting respected | Medium | Functional |
| EXP-NTF-003 | Notifications (BLOCKED) | Removed member | Member removed | Trigger an alert | n/a | The removed member receives nothing | High | Security |
| EXP-INV-022 | Invitation Reject (BLOCKED) | Invitee declines | Feature built | Decline the invitation | n/a | Invite marked declined; admin sees the status; code no longer works | Medium | Functional |
| EXP-ROLE-008 | Roles (BLOCKED) | Transfer admin / leave family | Feature built | Admin hands over, then leaves; member leaves | n/a | A family always has at least one admin; the leaver's old expenses stay | High | Functional |
| EXP-DUP-001 | Duplicate detection (BLOCKED) | Warn on a likely duplicate | Feature built | Save the same amount, category and date within a minute | n/a | Warning with "Save anyway" | Low | Functional |
| EXP-UPI-001 | Saved UPI (BLOCKED) | Save a UPI ID | Feature built | Add `name@okhdfc` | n/a | Validated format; masked display; same privacy rules as cards | Medium | Functional |
| EXP-DEL-010 | Account Deletion (BLOCKED) | Delete my account in-app | Feature built | Delete account | n/a | Data erased per policy; sole admin must transfer the family first | High | Security |

---

## 4. Test environments, data and execution notes

- **Environments:** (1) local (`localhost` API and a test database, safe for destructive tests), (2) hosted staging if available, (3) production smoke tests only (read-only plus the dedicated tester account). **Never run destructive or load tests on production data.**
- **Devices:** one Android phone (Android 10+), one small-screen Android, one iPhone (Expo Go or TestFlight), Chrome, Edge, Firefox and Safari. iOS has not been verified yet.
- **Seed data:** 3 families, 5 users, 14 default plus 3 custom categories, 10,000 expenses over 24 months across all four payment modes, budgets for 3 months, incomes, and one pending and one expired invite.
- **Time controls:** to test expiry (reset code 30 min, invite 7 days, JWT 30 days) change `expiresAt` in a test database, never in production.
- **Mail:** use a catch-all mailbox for staging so invitation and reset codes can be read.
- **Evidence:** store a screenshot or a short screen recording and the API response for every Critical and High case.

---

## 5. Final review

### 5.1 Totals

| | Count |
|---|---|
| **Executable test cases** (implemented and partial features) | **339** |
| **Placeholder cases for missing features** (BLOCKED) | **23** |
| **Grand total** | **362** |

**Executable cases by priority:** Critical **65**, High **140**, Medium **117**, Low **17** (total 339).
**Blocked cases by priority:** Critical 4, High 10, Medium 8, Low 1 (total 23).

**By type (executable):** Functional 86, Security 59, Edge Case 44, UI/UX 32, Validation 31, Negative 27, Database 26, Permission 15, Cross-platform 7, Performance 6, Integration 4, API 2.

### 5.2 Modules covered (and how they map to the 40 requested features)

| Requested feature | Covered in | Status in code |
|---|---|---|
| 1 Registration | AUTH-001 to 014 | Implemented |
| 2 Login / Logout | AUTH-015 to 030 | Implemented (logout is client-side only) |
| 3 Forgot / Reset password | PWD | Implemented |
| 4 User profile | PRO | Implemented |
| 5 Family creation | FAM | Implemented |
| 6 Invite member | INV-001 to 005, 014 to 017, 019 to 021 | Implemented |
| 7 Accept / Reject invitation | INV-006 to 013, 018, INV-022 | Accept implemented; **reject missing** |
| 8 Roles and permissions | ROLE, FAM-006/011, INV-015 | Partial (2 roles, no role change) |
| 9 to 11 Add / Edit / Delete expense | ADD, EDT, DEL | Implemented (hard delete) |
| 12 to 13 Categories, custom categories | CAT | Implemented |
| 14 Payment methods | PAY | Implemented (cards and banks); UPI IDs missing |
| 15 to 18 Cash, UPI, card, bank transfer | PAY-001 to 010 | Implemented as payment modes |
| 19 Recurring expenses | REC (blocked) | **Missing** |
| 20 Split expenses | SPL (blocked) | **Missing** |
| 21 to 23 Budgets and alerts | BUD, ALR | Implemented; total-budget alert missing |
| 24 to 27 History, search, filters, date range | HIS | Implemented (search is note-only) |
| 28 to 32 Dashboard, summaries, reports, charts | DSH, SUM, REP | Implemented |
| 33 Export / download | EXPT (blocked) | **Missing** |
| 34 Notifications | NTF (blocked), SET-004 | **Missing** |
| 35 Settings | SET | Implemented |
| 36 Currency and ₹ formatting | INR | Implemented |
| 37 to 39 Responsive UI, web, Android/iOS | UI | Implemented; **iOS not yet verified on a device** |
| 40 API and database validation | DB, SEC | Implemented |

### 5.3 Missing requirements identified

1. **G1 Recurring expenses**: no schema, API or UI.
2. **G2 Split expenses**: no schema, API or UI.
3. **G3 Saved UPI IDs**: the enum exists but the API accepts only CARD and BANK.
4. **G4 Export / download** (CSV or PDF): no endpoint or button.
5. **G5 Notifications**: no push, email or in-app alerts for budgets.
6. **G6 Future-date rule**: nothing stops future-dated expenses; the product must decide whether that is allowed.
7. **G7 Duplicate and double-submit protection**: no duplicate warning and no idempotency key. The client only disables the button while saving.
8. **G8 Undo for delete**: expenses are hard-deleted.
9. **G9 Delete account** in the app (privacy), and **leave family / transfer admin / change role**.
10. **G10 "Mobile Recharge" category**: absent from the 14 defaults though it is a common Indian expense.
11. **G11 Financial-year (April to March) view**: absent.
12. **G12 Email verification** at signup: absent, so invites and emails can be claimed by someone who does not own the address.
13. **Invitation rejection** by the invitee.
14. **Total-budget alert**: only category budgets raise an over-budget alert at save time.
15. **Search scope**: note only, not category, amount or member.

### 5.4 High-risk areas (test these first)

1. **Family data isolation** (cross-family reads and writes) and **private card labels**. A single mistake here leaks financial data.
2. **Money correctness**: integer paise end to end, totals across dashboard, history, budgets and reports, edits and deletes recalculating everything.
3. **Date and timezone handling**: dates are stored as UTC calendar dates and the server's default month uses UTC. Between 00:00 and 05:30 IST the "current month" can differ on the first and last day of a month.
4. **Session security**: tokens are not revoked on password change or reset and live for 30 days (sliding). Email change needs no password.
5. **Invite and reset codes**: brute force, expiry, binding to an email address. No email verification at signup.
6. **Network failure and double submit** on Add Expense (cold-start server, 45 s timeout, retry creating duplicates).
7. **Removed-member access**: must be cut off immediately even if the token is still valid.
8. **Unvalidated query parameters** on `/income` and `/family` (`month`). Verify they return 400, not 500.
9. **Release build configuration**: API URL fallback, EAS build, and the iOS build path, none of which has been verified on a device.
10. **Cold-start behaviour** of the free hosting tier (about 30 seconds): users may think the app is broken.

### 5.5 Tests that should be automated

The backend already has Node tests for invites, payment methods and the income/expense flow (`apps/backend/tests`). Extend these into a full API suite (run in CI against a throwaway test database) covering:
- All **AUTH**, **PWD**, **FAM**, **INV**, **ROLE** cases (token, 401/403/404 matrix).
- **ADD / EDT / DEL** validation and permission cases, including the amount boundaries, mass-assignment and cross-family attacks.
- **BUD / ALR / SUM / DSH** calculation cases, using a fixture and exact-paise assertions (for example the ₹50,000 budget with ₹12,500 + ₹5,000 + ₹2,500 spend, giving ₹20,000 and ₹30,000).
- **HIS** filters, sort and pagination; **DB** integrity cases (including constraints); **SEC** injection and header checks; **PAY** privacy cases.
- **Unit tests** for `inr()`, `formatAmountInput()`, `toPaise()`, month helpers (leap year, December to January, UTC edge).
- **UI smoke tests** with Playwright for the web app (login, add expense, dashboard) on every release; later, Maestro or Detox for the mobile app.
- **Load script** for 10,000 expenses (HIS-022) and concurrent saves (DB-011).

### 5.6 Tests that should remain manual

- Everything on a **real phone**: keyboard behaviour, safe areas, gesture bar, rotation, text scaling, TalkBack / VoiceOver, installation of the APK, PWA install, iPhone Add to Home Screen.
- **Visual and usability review**: chart readability, long text, empty and error states, colour and contrast.
- **Email delivery** (invite, reset, welcome): real inbox, spam folder, wording and Hindi text.
- **Network chaos**: airplane mode mid-save, slow 3G, cold-start waits, app killed during save.
- **Exploratory testing** by a family of real users (two phones in the same family, one admin and one member).
- **Cross-device concurrency** (same account on two devices, two members editing the same expense).

### 5.7 Release-blocking test cases

The release is blocked if **any** of these fail:

- **Data isolation and permissions:** EXP-FAM-009, FAM-011, INV-008, INV-009, INV-010, INV-015, ROLE-001, ROLE-003, EDT-008, EDT-009, DEL-005, DEL-006, CAT-008, PAY-007, PAY-008, PAY-012, PAY-018, PAY-022, HIS-021, SEC-001 to SEC-005, BUD-009.
- **Authentication:** AUTH-001, 002, 011, 015, 016, 020, 022, 025; PWD-001, 003, 006, 008; PRO-005, PRO-006.
- **Money correctness:** ADD-001 to ADD-003, ADD-018, EDT-001, DEL-001, DEL-003, BUD-001, BUD-002, DSH-002, SUM-001, SUM-003, INR-001, DB-001, DB-002, DB-004.
- **Injection and XSS:** SEC-007, SEC-008, AUTH-011.
- **Release build:** UI-017 (a release app must reach the real API).

Run all **65 Critical cases** before release; the list above names the most important ones. In addition, treat these High cases as blocking unless the product owner accepts the risk in writing: AUTH-023 and PWD-013 (token not revoked), PRO-004 (email change without password), SUM-006 and INR-008 (IST date handling), ADD-019 to ADD-021 (network failure while saving), INC-007 and SUM-007 (month validation).

### 5.8 Known limits of this document

- Written from the **source code only**. No test case has been run, so none is "passed". Items marked "verify" are open questions, not confirmed defects.
- The web app, the mobile app on **iOS**, the EAS-built APK and several mobile flows (the new tab-bar spacing, the save popup, the invite code panel for admins) have **not** been verified on a device.
- Numbers such as rate limits (30 / 20 / 10 / 120 per 15 minutes), the ₹2 crore amount cap, the 7-day invite expiry and the 30-minute reset expiry come from the code and must be updated if the code changes.
