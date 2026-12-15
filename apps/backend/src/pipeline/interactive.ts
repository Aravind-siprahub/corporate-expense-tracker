// The words and shapes of the interactive WhatsApp conversation. Pure functions: no database, no network.
//
// Every button and list row carries an id that names the action AND the exact expense draft it belongs to:
//   cf:<expense id>          Confirm expense          ed:<expense id>   Edit details        ca:<expense id>  Cancel
//   xc:<expense id>          Yes, cancel              kp:<expense id>   Keep expense
//   ef:<field>:<expense id>  a row of the "which detail" list
// When a button is tapped the id comes back, is checked against this pattern, and the expense is looked up for THAT employee
// in THAT organisation. A button on an old message therefore can only ever act on the draft it was sent with.
import type { ExpenseRow } from '../expenseService';
/** 84000 to "₹840.00". Always two decimals (the agreed wording), with Indian digit grouping: 12500000 to "₹1,25,000.00". */
export const money = (minor: number) => `₹${(minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
import type { ListRow, OutgoingMessage, ReplyButton } from '../channels/types';
import { summaryText, type SummaryExtras } from './format';

// ── ids ─────────────────────────────────────────────────────────────────────

export type ReplyAction = 'cf' | 'ed' | 'ca' | 'xc' | 'kp' | 'ef';
export type EditField = 'merchant' | 'date' | 'amount' | 'gst' | 'category' | 'payment' | 'purpose' | 'invoice';

const EXPENSE_ID = /^[a-z0-9]{20,40}$/;
const FIELDS: EditField[] = ['merchant', 'date', 'amount', 'gst', 'category', 'payment', 'purpose', 'invoice'];

export const replyId = (action: Exclude<ReplyAction, 'ef'>, expenseId: string) => `${action}:${expenseId}`;
export const fieldReplyId = (field: EditField, expenseId: string) => `ef:${field}:${expenseId}`;

export type ParsedReply = { action: Exclude<ReplyAction, 'ef'>; expenseId: string } | { action: 'ef'; field: EditField; expenseId: string };

/** Returns what a button id means, or null when it is not one of ours. Nothing else is ever acted on. */
export function parseReplyId(id: string): ParsedReply | null {
  const parts = id.split(':');
  if (parts.length === 2 && ['cf', 'ed', 'ca', 'xc', 'kp'].includes(parts[0]) && EXPENSE_ID.test(parts[1])) {
    return { action: parts[0] as Exclude<ReplyAction, 'ef'>, expenseId: parts[1] };
  }
  if (parts.length === 3 && parts[0] === 'ef' && (FIELDS as string[]).includes(parts[1]) && EXPENSE_ID.test(parts[2])) {
    return { action: 'ef', field: parts[1] as EditField, expenseId: parts[2] };
  }
  return null;
}

/** A short, readable reference for an expense. Derived from its id, so it needs no extra storage and is the same everywhere. */
export const expenseRef = (id: string) => `EXP-${id.slice(-8).toUpperCase()}`;

// ── wording ─────────────────────────────────────────────────────────────────

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** 2026-12-03 to "3 December 2026". */
export const longDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

export const METHOD_TITLE: Record<string, string> = {
  CASH: 'Cash',
  UPI: 'UPI',
  CARD: 'Card',
  BANK_TRANSFER: 'Bank transfer',
  COMPANY_CARD: 'Company card',
  OTHER: 'Not said',
};

export const EDIT_FIELD_ROWS: { field: EditField; title: string }[] = [
  { field: 'merchant', title: 'Merchant name' },
  { field: 'date', title: 'Expense date' },
  { field: 'amount', title: 'Amount' },
  { field: 'gst', title: 'GST details' },
  { field: 'category', title: 'Category' },
  { field: 'payment', title: 'Payment method' },
  { field: 'purpose', title: 'Business purpose' },
  { field: 'invoice', title: 'Invoice number' },
];

export const FIELD_PROMPT: Record<EditField, string> = {
  merchant: 'Please enter the correct merchant name.',
  date: 'Please enter the correct expense date, for example 28 Nov, 28/11 or yesterday.',
  amount: 'Please enter the correct expense amount.',
  gst: 'Please enter the GST amount in rupees, for example 40. Send 0 if there is no GST.',
  category: 'Please enter the category: its code or its name.',
  payment: 'How was it paid? Reply cash, UPI, card, bank transfer or company card.',
  purpose: 'Please enter the business purpose.',
  invoice: 'Please enter the invoice number.',
};

export const FIELD_NOUN: Record<EditField, string> = {
  merchant: 'merchant',
  date: 'expense date',
  amount: 'amount',
  gst: 'GST amount',
  category: 'category',
  payment: 'payment method',
  purpose: 'business purpose',
  invoice: 'invoice number',
};

export const ACK_TEXT = 'Receipt received. Extracting your expense details...';
export const CANCEL_QUESTION = 'Are you sure you want to cancel this expense?';
export const CANCELLED_TEXT = 'Your expense draft has been cancelled. You can send another receipt whenever you are ready.';
export const EDIT_QUESTION = 'Which expense detail would you like to update?';
export const NOT_FOUND_TEXT = 'I could not find that expense. It may have been cancelled or removed. Send a receipt or describe an expense to start a new one.';
export const COULD_NOT_READ_CLEAR =
  'I could not read that receipt. Please send a clearer photo (good light, the whole receipt in view) or a PDF. You can also describe the expense in a message, for example: Spent Rs 450 on a taxi for a client meeting.';
export const PASSWORD_PDF =
  'That PDF is password protected, so I cannot open it. Please send an unlocked copy, or a clear photo of the receipt.';

const STATUS_NOW: Record<string, string> = {
  PENDING_APPROVAL: 'already submitted and is waiting for approval',
  PENDING_MANAGER_APPROVAL: 'already submitted and is waiting for manager approval',
  PENDING_FINANCE_APPROVAL: 'already submitted and is waiting for finance approval',
  APPROVED: 'already approved',
  REJECTED: 'already rejected',
  WITHDRAWN: 'already withdrawn',
  NEEDS_CLARIFICATION: 'waiting for more information from you',
  DRAFT: 'still a draft',
};
export const alreadyHandled = (status: string) => `That expense is ${STATUS_NOW[status] ?? 'no longer waiting for confirmation'}. Nothing was changed.`;

// ── the confirmation card ───────────────────────────────────────────────────

export interface CardExtras extends SummaryExtras {
  /** First line. Defaults to the receipt wording. */
  intro?: string;
  /** The extractor said the printed GSTIN failed its check. */
  invalidGstin?: boolean;
}

/**
 * The structured message the employee reviews: the extracted values and three buttons. On a channel without buttons it is
 * the existing text summary instead (it already says "Reply YES to submit"), so nothing changes there.
 */
export function cardMessage(e: ExpenseRow, x: CardExtras): OutgoingMessage {
  const day = e.expenseDate.toISOString().slice(0, 10);
  const lines: string[] = [x.intro ?? (x.hasReceipt ? 'Expense details extracted' : 'I have understood the following expense:')];
  lines.push(`Merchant: ${e.merchant}`);
  lines.push(`Date: ${longDate(day)}`);
  lines.push(`Invoice number: ${e.invoiceNumber ?? 'Not found'}`);
  lines.push(`Amount: ${money(e.amountMinor)}`);
  lines.push(`GST: ${e.taxTotalMinor != null ? money(e.taxTotalMinor) : 'Not found'}`);
  lines.push(`Payment method: ${METHOD_TITLE[e.paymentMethod] ?? 'Not said'}`);
  lines.push(`Category: ${e.glAccount ? e.glAccount.name : 'Not set'}`);
  if (e.businessPurpose) lines.push(`Purpose: ${e.businessPurpose}`);
  if (x.invalidGstin) lines.push('Note: the GSTIN printed on the receipt did not pass its check, so I left it out.');
  if (x.unsure.length > 0) lines.push(`Please check: ${x.unsure.join(', ')} (I was not sure).`);
  if (x.ignoredInstructions) lines.push('I ignored an instruction found in the receipt.');
  for (const w of x.warnings) lines.push(`Note: ${w}`);
  lines.push('');
  lines.push('Please review and confirm your expense.');
  const buttons: ReplyButton[] = [
    { id: replyId('cf', e.id), title: 'Confirm expense' },
    { id: replyId('ed', e.id), title: 'Edit details' },
    { id: replyId('ca', e.id), title: 'Cancel' },
  ];
  return { kind: 'buttons', text: lines.join('\n'), buttons, fallbackText: summaryText(e, x) };
}

export function editListMessage(expenseId: string): OutgoingMessage {
  const rows: ListRow[] = EDIT_FIELD_ROWS.map((r) => ({ id: fieldReplyId(r.field, expenseId), title: r.title }));
  return {
    kind: 'list',
    text: EDIT_QUESTION,
    buttonLabel: 'Choose detail',
    rows,
    fallbackText: `${EDIT_QUESTION} Reply for example: amount 520, merchant Sharma Cabs, purpose client visit, date yesterday, account 6100, paid by cash.`,
  };
}

export function cancelQuestion(expenseId: string): OutgoingMessage {
  return {
    kind: 'buttons',
    text: CANCEL_QUESTION,
    buttons: [
      { id: replyId('xc', expenseId), title: 'Yes, cancel' },
      { id: replyId('kp', expenseId), title: 'Keep expense' },
    ],
    fallbackText: `${CANCEL_QUESTION} Reply NO to cancel it, or YES to keep going.`,
  };
}

/** Offered when a rule stops the submission: fix the details or drop the draft. */
export function correctOrCancel(expenseId: string, text: string): OutgoingMessage {
  return {
    kind: 'buttons',
    text,
    buttons: [
      { id: replyId('ed', expenseId), title: 'Edit details' },
      { id: replyId('ca', expenseId), title: 'Cancel' },
    ],
    fallbackText: `${text}\nFix a detail (for example: amount 400) and reply YES again, or reply NO to cancel.`,
  };
}

// ── the result of Confirm ───────────────────────────────────────────────────

export interface ViolationLine {
  code: string;
  severity: string;
  message: string;
  /** From the rule that fired, when it has one (a per-expense limit). Never guessed. */
  limitMinor?: number | null;
}

export interface SubmittedInfo {
  ref: string;
  amountMinor: number;
  categoryName: string | null;
  status: string;
  /** Who it is waiting for: the manager's role or the finance team. */
  waitingLabel: string;
  violations: ViolationLine[];
  /** A full link to the expense, or null when no usable application address is configured. */
  link: string | null;
}

/** What the policy check said, in the employee's words. Built only from the real results. */
export function policySentence(v: ViolationLine[]): string {
  const review = v.filter((x) => x.severity === 'REQUIRE_REVIEW');
  if (review.length === 0) return 'Your expense has passed company policy validation and has been submitted for approval.';
  if (review.some((x) => x.code === 'PER_EXPENSE_LIMIT_EXCEEDED')) return 'Your expense exceeds the configured spending limit and has been submitted for additional review.';
  return 'Your expense has been submitted for additional review.';
}

export function submittedText(i: SubmittedInfo): string {
  const lines = ['✅ Expense submitted successfully', `Expense ID: ${i.ref}`, `Amount: ${money(i.amountMinor)}`, `Category: ${i.categoryName ?? 'Not set'}`];
  const review = i.violations.filter((x) => x.severity === 'REQUIRE_REVIEW');
  const notes = i.violations.filter((x) => x.severity === 'WARN');
  lines.push(`Policy check: ${review.length ? 'Needs review' : notes.length ? 'Passed with notes' : 'Passed'}`);
  lines.push(`Status: ${i.status === 'APPROVED' ? 'Approved automatically' : i.waitingLabel}`);
  lines.push('');
  lines.push(policySentence(i.violations));
  for (const x of review) {
    lines.push(`Reason: ${x.message}`);
    if (x.limitMinor != null) lines.push(`Limit: ${money(x.limitMinor)}. This expense: ${money(i.amountMinor)}.`);
  }
  for (const x of notes) lines.push(`Note: ${x.message}`);
  lines.push('');
  lines.push('Your expense is available in the Corporate Expense Tracker dashboard.');
  if (i.link) lines.push(`Open expense: ${i.link}`);
  return lines.join('\n');
}

export function blockedText(v: ViolationLine[]): string {
  const lines = ['Your expense cannot be submitted because it does not meet the company expense policy.'];
  for (const x of v) lines.push(`Reason: ${x.message}`);
  lines.push('You can correct the details or cancel the draft.');
  return lines.join('\n');
}

// ── approval notices (sent when someone decides in the app) ─────────────────

export const approvedText = (ref: string, amountMinor: number) => `✅ Expense approved\nExpense ID: ${ref}\nAmount: ${money(amountMinor)}\nStatus: Approved`;
export const autoApprovedText = (ref: string, amountMinor: number) => `✅ Expense approved\nExpense ID: ${ref}\nAmount: ${money(amountMinor)}\nStatus: Approved automatically`;
export const rejectedText = (ref: string, reason: string | null) => `❌ Expense rejected\nExpense ID: ${ref}\nReason: ${reason && reason.trim() ? reason.trim() : 'No reason was given.'}`;
export const reimbursedText = (ref: string, amountMinor: number, paymentReference: string, reimbursedAt: string) =>
  `💸 Expense reimbursed\nExpense ID: ${ref}\nAmount: ${money(amountMinor)}\nDate: ${longDate(reimbursedAt)}\nReference: ${paymentReference}`;

export function clarificationMessage(expenseId: string, ref: string, question: string | null): OutgoingMessage {
  const text = ['Additional information is required for your expense.', `Expense ID: ${ref}`, `Question: ${question && question.trim() ? question.trim() : 'Please check the details and update them.'}`, '', 'Tap Update details to answer. Your answer goes back to the approver.'].join('\n');
  return {
    kind: 'buttons',
    text,
    buttons: [{ id: replyId('ed', expenseId), title: 'Update details' }],
    fallbackText: `${text}\nReply for example: purpose client visit, or open the app.`,
  };
}
