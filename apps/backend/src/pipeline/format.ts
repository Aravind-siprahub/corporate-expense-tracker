// The words the system says in a chat. Short, plain, one idea per message. No markdown, no emoji: it must read
// the same on WhatsApp, Slack and email.
import { inr } from '../policyEngine';
import type { ExpenseRow } from '../expenseService';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 2026-11-29 to "29 Nov". */
export const dayLabel = (iso: string) => {
  const [, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
};

const METHOD: Record<string, string> = {
  CASH: 'cash',
  UPI: 'UPI',
  CARD: 'card',
  BANK_TRANSFER: 'bank transfer',
  COMPANY_CARD: 'company card',
  OTHER: 'not said',
};

export const STATUS_WORDS: Record<string, string> = {
  DRAFT: 'draft',
  NEEDS_CONFIRMATION: 'waiting for your confirmation',
  PENDING_APPROVAL: 'pending approval',
  PENDING_MANAGER_APPROVAL: 'pending manager approval',
  PENDING_FINANCE_APPROVAL: 'pending finance approval',
  NEEDS_CLARIFICATION: 'needs more information',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  WITHDRAWN: 'withdrawn',
};

export const HELP_TEXT = [
  'Here is what I can do:',
  '- Send a photo or PDF of a receipt.',
  '- Or describe an expense: Spent Rs 450 on a taxi for a client meeting',
  '- Send "status" to see your recent expenses.',
  '- Send "details" to see the expense waiting for you again.',
  'I will show you what I understood. Reply YES to submit it, NO to cancel, or fix a detail, for example: amount 520',
].join('\n');

export const EARLIER_DRAFT_WAITING = (summary: string) =>
  `Note: an earlier expense (${summary}) was never confirmed. It is still saved as a draft in the Expense Tracker app, where you can finish or delete it. What I show next is the new one.`;

export const NOTHING_WAITING =
  'There is nothing waiting for you to confirm. Send a photo of a receipt, or describe an expense in a message.';

export const UNSUPPORTED_MESSAGE =
  'I can read photos or PDFs of receipts, and text messages. I could not use that message. Send "help" for the options.';

export const UNSUPPORTED_FILE =
  'I could not use that file. Please send a clear photo (JPEG, PNG or WebP) or a PDF of the receipt, up to 10 MB.';

export const COULD_NOT_READ =
  'I could not read that receipt. Your receipt is saved. Please tell me about it in a message, for example: Spent Rs 450 on a taxi for a client meeting';

export const FAILED_APOLOGY = 'Sorry, something went wrong on our side and I could not finish that. Please try again in a minute, or use the app.';

export const FIX_HINT = 'To fix a detail, reply for example: amount 520, merchant Sharma Cabs, purpose client visit, date yesterday, account 6100, paid by cash.';

export interface SummaryExtras {
  /** Messages about company rules this expense would break (already worded). */
  warnings: string[];
  /** Fields the AI was not sure about. */
  unsure: string[];
  hasReceipt: boolean;
  /** An instruction in the message was ignored. */
  ignoredInstructions?: boolean;
}

/** What the system understood, for the employee to confirm. */
export function summaryText(e: ExpenseRow, x: SummaryExtras): string {
  const lines: string[] = [];
  lines.push(e.merchant);
  const account = e.glAccount ? ` · ${e.glAccount.name}` : '';
  lines.push(`${dayLabel(e.expenseDate.toISOString().slice(0, 10))} · ${inr(e.amountMinor)}${account}`);
  lines.push(`Paid by: ${METHOD[e.paymentMethod] ?? 'not said'} · Purpose: ${e.businessPurpose}`);
  if (e.supplierGstin) lines.push(`GSTIN: ${e.supplierGstin}`);
  if (x.unsure.length > 0) lines.push(`Not sure about: ${x.unsure.join(', ')}. Please check.`);
  if (x.ignoredInstructions) lines.push('I ignored an instruction found in your message.');
  for (const w of x.warnings) lines.push(`Note: ${w}`);
  lines.push('');
  lines.push('Reply YES to submit, or NO to cancel.');
  lines.push(FIX_HINT);
  return lines.join('\n');
}

export function statusText(rows: { merchant: string; amountMinor: number; status: string; expenseDate: Date }[]): string {
  if (rows.length === 0) return 'You have no expenses yet.';
  return ['Your latest expenses:', ...rows.map((r) => `- ${dayLabel(r.expenseDate.toISOString().slice(0, 10))}, ${r.merchant}, ${inr(r.amountMinor)}: ${STATUS_WORDS[r.status] ?? r.status}`)].join('\n');
}
