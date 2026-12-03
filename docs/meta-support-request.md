# Meta support request: WhatsApp test account locked (131031)

Internal development testing only, dummy data. No credentials are included; never paste a token or the app secret into a support case.

## Where to submit (all free)

1. Sign in to Meta Business Suite with the account that owns the business portfolio, then open **Business Support Home** (business.facebook.com/business-support-home). Choose **Get support**, pick **WhatsApp** (or "WhatsApp Business Platform"), and choose the closest option such as "Account locked or restricted" or "Cloud API error". If a chat or request form is offered, paste the text below. Which support channels appear depends on the account; if none does, use step 2.
2. Developer route: developers.facebook.com, **Support**, then **Report a bug** or **Direct support** for the WhatsApp Business Platform. Pick the app below and paste the same text.
3. Attach: a screenshot of **WhatsApp Manager, Overview/Account health** showing the status, and one of the app's **WhatsApp, API Setup** page.
4. Meta does not say how long a case takes. Reply to its follow-ups in the same case rather than opening new ones.

## Text to paste

**Subject:** WhatsApp Business Account locked (error 131031) on the official Meta test account during internal development testing

Hello Meta support,

Our WhatsApp Business Account, created by Meta as the test account for our app, rejects every outgoing message after the API accepts it. The status webhook reports `failed` with error **131031, "Business Account locked"**. We are building an internal expense-tracking prototype with dummy data only and have not sent anything to customers or used unofficial tools.

- WhatsApp Business Account: "Test Messaging Account", ID **2466067740860395** (review status APPROVED, business verification not_verified)
- Phone number: Meta test number +1 555-191-7713 ("Test Number"), phone number ID **1508685438991120**, status CONNECTED, quality GREEN
- Business portfolio ID: **1165423392737979**
- App ID: **1561254682475275** (development mode)
- Recipient: our own developer phone number, which messaged the test number first (customer service window open). We send only free-form and interactive reply messages inside that window, never templates or business-initiated messages.
- Token: a System User token with whatsapp_business_messaging and whatsapp_business_management (the earlier error 131005 was fixed that way)

What we see:
- POST /{phone-number-id}/messages returns a message id (accepted), then the status webhook reports `failed`, code 131031. Several occurrences between 2026-12-03 06:52 and 07:10 UTC. We then stopped sending and do not retry while the account is locked.
- The Health Status API for the phone number shows `can_send_message: BLOCKED`, with: WABA entity error 141006 (payment method), BUSINESS entity errors 141010 (business verification not passed) and 131000 (business profile incomplete: Legal Name, Country, Website). The phone number and app entities show AVAILABLE.

Questions:
1. Is 131031 on this account caused by those health-status items, or by something else? Please state the exact restriction.
2. Can the official test number send interactive reply messages to our own verified test recipient inside the 24-hour window without business verification or a payment method, as the setup guide implies for test use?
3. If not, which minimum free step unlocks that (for example completing the business profile)?

Message ids and trace ids (wamid and fbtrace_id) are attached below. Thank you.

**Attach/paste:** the message ids from your own audit log (see the next section) and, if available, the `fbtrace_id` from any failed API response.

## Message ids to attach (kept out of this file on purpose)

Failed message ids are stored in the audit log (`channel.delivery_failed`, field `providerMessageId`). They contain the recipient number in encoded form, so they are given to the account owner only. Three earlier failures: 2026-12-03 06:52:08, 06:54:19 and 07:02:01 UTC.

## Free official options (no new account or app created)

- The support case above.
- Complete the business profile (Legal Name, Country, Website) in Business Suite, Settings, Business info. Free, no payment or verification. Meta's own health message says integrity checks cannot proceed without it. Left for you to decide.
- Nothing else is officially documented for sending real interactive messages from this account without Meta lifting the lock.
