import { Link } from 'react-router-dom';
import { LegalList, LegalSection, LegalShell } from '../_components/LegalShell';
import { LEGAL_COMPANY, LEGAL_EMAIL } from '../_lib/legal';

export default function DataDeletionPage() {
  return (
    <LegalShell
      title="Data deletion instructions"
      intro={`This page explains how to remove your information from Expense Tracker, run by ${LEGAL_COMPANY}, including data you sent through WhatsApp. It also says plainly what can be removed and what cannot.`}
    >
      <LegalSection title="1. What you can do yourself, right now">
        <LegalList>
          <li>
            <strong>Unlink WhatsApp (or Slack):</strong> open Expense Tracker, go to Settings, and unlink the account. It stops working at once and the service can no longer match your messages to you.
          </li>
          <li>
            <strong>Delete a draft expense:</strong> an expense you have not yet submitted can be deleted from the app. Its receipt stays stored without an expense attached, until the retention period
            your company set (if any) removes it, or until you ask us under step 2.
          </li>
          <li>
            <strong>Delete the chat on your phone:</strong> this clears your own copy only. It does not remove what the service or Meta holds.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="2. Ask us to delete your information">
        <p>
          Email <span className="font-medium text-slate-900">{LEGAL_EMAIL}</span> with the subject &quot;Data deletion request&quot; and include:
        </p>
        <LegalList>
          <li>Your full name and the email address of your Expense Tracker account.</li>
          <li>The name of your company.</li>
          <li>The WhatsApp number you linked, if you want chat data removed. You can send the request from your account email so we can match it.</li>
          <li>What you want removed: everything we can, or specific items such as receipts or chat messages.</li>
        </LegalList>
        <p>
          We will ask your company&apos;s finance team to take part where the data is part of its records, because the company decides how its expense records are kept.
        </p>
      </LegalSection>

      <LegalSection title="3. What can be removed">
        <LegalList>
          <li>Your WhatsApp or Slack link, so the service no longer holds your number against your account.</li>
          <li>The text and attachments of your chat messages.</li>
          <li>Receipt files, including receipts not attached to any expense.</li>
          <li>Your access to your company&apos;s account: your company&apos;s finance admin can deactivate you, which ends your use of its expense account.</li>
        </LegalList>
      </LegalSection>

      <LegalSection title="4. What we cannot simply remove, and why">
        <LegalList>
          <li>
            <strong>Submitted expense records</strong> (amounts, dates, merchants, approvals): these are your company&apos;s financial records. They are withdrawn or kept, not erased, so the company&apos;s
            accounts stay accurate. Your company may have its own duty to keep them.
          </li>
          <li>
            <strong>The activity log:</strong> it is append-only by design, so that a record of who did what cannot be altered afterwards. It is never removed by the service.
          </li>
          <li>
            <strong>The record that a receipt or message existed:</strong> after a file or message text is deleted, the service keeps the small record of it (who, when, size and fingerprint) so that
            duplicates and history still make sense.
          </li>
          <li>
            <strong>Copies at other providers:</strong> Meta handles WhatsApp messages under its own policy (its documentation gives a maximum of 30 days for the Cloud API), and an AI provider handles
            receipts it was sent under its own policy. We cannot delete data held by them. See the <Link to="/privacy" className="font-medium text-primary-700 underline">Privacy Policy</Link>.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="5. What happens next">
        <p>
          We will reply to your email to confirm what has been removed and what has been kept, with the reason for anything kept. If you did not receive a reply, contact us again at the address above.
        </p>
      </LegalSection>
    </LegalShell>
  );
}
