import { Link } from 'react-router-dom';
import { LegalList, LegalSection, LegalShell } from '../_components/LegalShell';
import { LEGAL_COMPANY, LEGAL_EMAIL } from '../_lib/legal';

export default function PrivacyPage() {
  return (
    <LegalShell
      title="Privacy Policy"
      intro={`Expense Tracker is a company expense service run by ${LEGAL_COMPANY}. Employees record expenses and receipts through the website, the mobile app, WhatsApp and, where their company has turned them on, Slack and email. Managers and finance teams review and approve them. This policy explains what information the service handles, why, who can see it, and what you can do about it.`}
    >
      <LegalSection title="1. Whose data this is">
        <p>
          Expense records belong to the company (organisation) that invited you. Your company decides who has an account, which expense rules apply and how long receipts and chat messages are kept. The
          service keeps each company&apos;s data separate from every other company&apos;s.
        </p>
      </LegalSection>

      <LegalSection title="2. Information we handle">
        <LegalList>
          <li>
            <strong>Account:</strong> your name, email address and password. The password is stored only as a one-way hash, never in readable form.
          </li>
          <li>
            <strong>Your place in the company:</strong> your role (employee, manager or finance admin), your manager, your employee code if one was set, and whether your account is active.
          </li>
          <li>
            <strong>Expenses:</strong> merchant, date, amount and currency, the expense category, payment method, business purpose, project reference, the supplier&apos;s GST number, invoice number, tax
            amounts, the approval history and the policy checks that ran.
          </li>
          <li>
            <strong>Receipts:</strong> the photo or PDF you upload or send, its file type and size, a fingerprint of the file (SHA-256) used to spot duplicates, and the details read from it.
          </li>
          <li>
            <strong>Chat messages:</strong> when you link WhatsApp or Slack, we store the identifier of that account (for WhatsApp, your phone number). We then keep the messages you send us (text and
            attachments) and our replies. The service shows your number only in shortened form, such as ••••3210.
          </li>
          <li>
            <strong>People we do not recognise:</strong> if an unlinked number or account messages the service, we keep no text and no attachment. We keep only a one-way hash and the last four
            characters of the identifier, to avoid repeating replies, and we send at most one generic reply a day.
          </li>
          <li>
            <strong>Activity log:</strong> a record of who did what and when (for example, an expense submitted, approved or rejected, or an account linked).
          </li>
          <li>
            <strong>Sign-in session:</strong> a sign-in token that lasts 30 days. The website keeps it in your browser&apos;s storage. The mobile app keeps it in the phone&apos;s secure storage.
          </li>
        </LegalList>
        <p>The website and mobile app do not include advertising or third-party analytics tools.</p>
      </LegalSection>

      <LegalSection title="3. Why we use it">
        <LegalList>
          <li>To record, check and route expenses for approval, and to tell you the result.</li>
          <li>To read receipts automatically and suggest the details and the expense category.</li>
          <li>To check each expense against your company&apos;s expense policy.</li>
          <li>To confirm it is really you when you link a chat account. You prove it by sending a one-time code, valid for 15 minutes, from the account you want to link.</li>
          <li>To keep the service secure and to keep an accurate record of who changed what.</li>
        </LegalList>
      </LegalSection>

      <LegalSection title="4. Automatic receipt reading (AI)">
        <p>
          To read a receipt, the service sends the receipt image or PDF, or the text of your message, together with your company&apos;s list of active expense categories and its time zone, to an AI
          provider over the internet. The provider is chosen in the service&apos;s configuration; the service supports Groq and Anthropic. The result is a suggestion: you review the details and confirm
          or correct them before the expense is submitted.
        </p>
        <p>
          We do not control how long an AI provider keeps what it receives. That is governed by the provider&apos;s own terms and privacy policy.
        </p>
      </LegalSection>

      <LegalSection title="5. WhatsApp">
        <p>
          WhatsApp messages travel through Meta&apos;s WhatsApp Business Platform. Meta receives and processes those messages under its own terms and privacy policy. Meta&apos;s documentation says the
          Cloud API keeps messages for a maximum of 30 days. Our service checks a cryptographic signature on every message Meta delivers and rejects anything that is not signed by Meta.
        </p>
      </LegalSection>

      <LegalSection title="6. Who can see your information">
        <LegalList>
          <li>You, and the people in your company whose role requires it: your manager and the finance team, to review and approve expenses.</li>
          <li>The company that runs this service, for operating and securing it.</li>
          <li>Service providers that carry out part of the work: cloud hosting and database providers, the AI provider (section 4), Meta (section 5), and, only where your company has turned them on,
            Slack and the email service used to send and receive messages.</li>
        </LegalList>
        <p>We do not sell personal information and we do not use it for advertising.</p>
      </LegalSection>

      <LegalSection title="7. How we protect it">
        <LegalList>
          <li>Receipt files are encrypted (AES-256-GCM) before they are stored. Production use of the service requires the encryption key to be set, and the files cannot be read without it.</li>
          <li>Receipts are kept in private storage, not a public link.</li>
          <li>Passwords are stored as one-way hashes.</li>
          <li>Access is limited by role and by company. One company cannot see another company&apos;s data.</li>
          <li>The activity log is append-only: entries are added, not changed or removed.</li>
          <li>Incoming WhatsApp messages are accepted only with a valid Meta signature, and repeated deliveries of the same message are stored once.</li>
        </LegalList>
        <p>No system is perfectly secure. If you think your account has been used without your permission, tell us at once (section 10).</p>
      </LegalSection>

      <LegalSection title="8. How long we keep it">
        <p>Your company&apos;s finance admin sets the retention periods. Nothing is removed automatically unless they set a period.</p>
        <LegalList>
          <li>
            <strong>Receipt files:</strong> once a period is set (between 30 days and 10 years), a file is deleted when it is older than that period and its expense is finished (approved, rejected or
            withdrawn), or it was never attached to an expense. The record that the receipt existed (who uploaded it, when, its size and fingerprint) stays.
          </li>
          <li>
            <strong>Chat messages:</strong> once a period is set, the text and attachment reference of finished messages are removed. The record that a message arrived stays.
          </li>
          <li>
            <strong>Expense records and the activity log:</strong> kept for your company&apos;s accounting and audit needs. The service does not delete them on a schedule.
          </li>
        </LegalList>
      </LegalSection>

      <LegalSection title="9. Your choices">
        <LegalList>
          <li>Unlink your WhatsApp or Slack account at any time in Settings. It stops working immediately.</li>
          <li>Delete an expense you have not yet submitted. A submitted expense can be withdrawn but the record is kept.</li>
          <li>Ask us to delete or correct your information. See <Link to="/data-deletion" className="font-medium text-primary-700 underline">how to request deletion</Link>, including what we cannot delete.</li>
          <li>Delete your chat history on your own phone. That does not remove copies we or Meta hold under sections 2 and 5.</li>
        </LegalList>
      </LegalSection>

      <LegalSection title="10. Contact">
        <p>
          Questions, corrections and requests about your information: <span className="font-medium text-slate-900">{LEGAL_EMAIL}</span>. Operator: {LEGAL_COMPANY}.
        </p>
      </LegalSection>

      <LegalSection title="11. Changes to this policy">
        <p>When we change this policy we update the date at the top of this page.</p>
      </LegalSection>
    </LegalShell>
  );
}
