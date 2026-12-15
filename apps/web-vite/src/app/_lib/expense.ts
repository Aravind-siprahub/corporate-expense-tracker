import type { Tone } from '../_components/ui';

export type ExpenseStatus =
  | 'DRAFT'
  | 'NEEDS_CONFIRMATION'
  | 'PENDING_APPROVAL'
  | 'PENDING_MANAGER_APPROVAL'
  | 'PENDING_FINANCE_APPROVAL'
  | 'NEEDS_CLARIFICATION'
  | 'APPROVED'
  | 'REJECTED'
  | 'WITHDRAWN';

export const STATUS_LABEL: Record<ExpenseStatus, string> = {
  DRAFT: 'Draft',
  NEEDS_CONFIRMATION: 'Needs your confirmation',
  PENDING_APPROVAL: 'Pending approval',
  PENDING_MANAGER_APPROVAL: 'Pending manager approval',
  PENDING_FINANCE_APPROVAL: 'Pending finance approval',
  NEEDS_CLARIFICATION: 'Needs clarification',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  WITHDRAWN: 'Withdrawn',
};

export const STATUS_TONE: Record<ExpenseStatus, Tone> = {
  DRAFT: 'slate',
  NEEDS_CONFIRMATION: 'amber',
  PENDING_APPROVAL: 'blue',
  PENDING_MANAGER_APPROVAL: 'blue',
  PENDING_FINANCE_APPROVAL: 'purple',
  NEEDS_CLARIFICATION: 'amber',
  APPROVED: 'green',
  REJECTED: 'red',
  WITHDRAWN: 'slate',
};

export const PAYMENT_LABEL: Record<string, string> = {
  CASH: 'Cash',
  UPI: 'UPI',
  CARD: 'Card',
  BANK_TRANSFER: 'Bank transfer',
  COMPANY_CARD: 'Company card',
  OTHER: 'Other',
};

export interface ReceiptSummary {
  id: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  pageCount: number;
  extractionStatus: 'PENDING' | 'DONE' | 'FAILED';
  extractionModel: string | null;
  createdAt: string;
}

export interface ReimbursementInfo {
  status: 'PENDING' | 'REIMBURSED';
  reimbursedAt: string | null;
  reference: string | null;
  recordedBy: string | null;
}

export interface ExpenseRow {
  id: string;
  status: ExpenseStatus;
  merchant: string;
  expenseDate: string;
  amountMinor: number;
  currency: string;
  paymentMethod: string;
  glAccountId: string | null;
  glAccount: { id: string; code: string; name: string; active: boolean } | null;
  businessPurpose: string;
  projectRef: string | null;
  supplierGstin: string | null;
  invoiceNumber: string | null;
  taxCgstMinor: number | null;
  taxSgstMinor: number | null;
  taxIgstMinor: number | null;
  taxTotalMinor: number | null;
  sourceChannel: string;
  aiConfidence?: number | null;
  fieldConfidence?: Record<string, number> | null;
  /** What the AI read, kept separate from what the employee confirmed. */
  aiExtractedJson?: unknown;
  receipts?: ReceiptSummary[];
  reimbursement?: ReimbursementInfo | null;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
  submitter: { id: string; name: string; email: string };
}

export interface ApprovalRecord {
  decision: 'APPROVED' | 'REJECTED' | 'NEEDS_CLARIFICATION';
  tier: 'MANAGER' | 'FINANCE' | 'SYSTEM';
  comment: string | null;
  decidedAt: string;
  decidedBy: string;
}

export interface ExpenseDetail extends ExpenseRow {
  approvalStage?: 'PENDING_MANAGER_APPROVAL' | 'PENDING_FINANCE_APPROVAL' | null;
  /** A short readable reference (EXP-XXXXXXXX), the same one WhatsApp messages use. */
  reference?: string;
  canDecide: boolean;
  waitingFor: string | null;
  noEligibleApprover: boolean;
  approvals: ApprovalRecord[];
  policyCheck: { preview: boolean; blocked: boolean; violations: import('./policy').Violation[] };
  duplicates?: Duplicates;
  timeline: { at: string; action: string; actor: string; before: unknown; after: unknown }[];
}

export const EDITABLE: ExpenseStatus[] = ['DRAFT', 'NEEDS_CONFIRMATION', 'PENDING_APPROVAL', 'PENDING_MANAGER_APPROVAL', 'PENDING_FINANCE_APPROVAL', 'NEEDS_CLARIFICATION'];

export const ACTION_LABEL: Record<string, string> = {
  'expense.created': 'Created',
  'expense.created_from_receipt': 'Created from scanned receipt',
  'expense.updated': 'Edited',
  'expense.submitted': 'Submitted for approval',
  'expense.withdrawn': 'Withdrawn',
  'expense.confirmed': 'Confirmed the details',
  'expense.discarded': 'Discarded',
  'expense.routed': 'Sent for approval',
  'expense.manager_approved': 'Manager approved · sent to finance',
  'expense.reviewer_assigned': 'Approval reviewer assigned',
  'expense.approved': 'Approved',
  'expense.rejected': 'Rejected',
  'expense.clarification_requested': 'Question asked',
  'expense.auto_approved': 'Approved automatically',
  'expense.reimbursed': 'Reimbursed',
  'expense.deleted': 'Deleted',
  'expense.notified': 'Chat notice sent',
  'expense.notification_not_sent': 'Chat notice not sent',
  'expense.notification_unavailable': 'Chat notice not attempted',
  'expense.notification_failed': 'Chat notice not delivered',
};

/**
 * One plain line of detail for the chat-notice entries in the history. "Sent" only ever means the provider accepted the
 * request: delivery is a separate fact, and it is shown as such.
 */
export function timelineNote(t: { action: string; after: unknown }): string | null {
  const a = (t.after ?? {}) as {
    channel?: string;
    reason?: string;
    code?: number | null;
    title?: string | null;
    reference?: string | null;
    reimbursedAt?: string | null;
  };
  if (t.action === 'expense.reimbursed') {
    const parts = [a.reference ? `Ref: ${a.reference}` : null, a.reimbursedAt ?? null].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : null;
  }
  // A message from the in-app test chat was simulated: it must never read as a WhatsApp message.
  if (a.channel === 'CONSOLE' && t.action === 'expense.notified') return 'Simulated test message in the app test chat. It was not sent through WhatsApp.';
  const where = a.channel === 'SLACK' ? 'Slack' : a.channel === 'CONSOLE' ? 'The test chat' : 'WhatsApp';
  switch (t.action) {
    case 'expense.notified':
      return `${where} accepted the message. Delivery is not confirmed.`;
    case 'expense.notification_not_sent':
      return a.reason ?? `The ${where} message was not sent.`;
    case 'expense.notification_unavailable':
      return a.reason ?? `No ${where} message was attempted.`;
    case 'expense.notification_failed':
      return `${where} reported that the message was not delivered${a.code ? ` (code ${a.code}${a.title ? `: ${a.title}` : ''})` : ''}.`;
    default:
      return null;
  }
}

const BADGE: Record<Tone, string> = {
  blue: 'bg-blue-50 text-blue-700 ring-blue-200',
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  red: 'bg-rose-50 text-rose-700 ring-rose-200',
  amber: 'bg-amber-50 text-amber-700 ring-amber-200',
  purple: 'bg-violet-50 text-violet-700 ring-violet-200',
  teal: 'bg-teal-50 text-teal-700 ring-teal-200',
  slate: 'bg-slate-100 text-slate-600 ring-slate-200',
};
export const badgeClass = (s: ExpenseStatus) =>
  `inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${BADGE[STATUS_TONE[s]]}`;

/** Optional tax field: "" gives null, "180.50" gives 18050 paise, an invalid entry gives undefined. */
export function toMinorOptional(text: string): number | null | undefined {
  const t = text.replace(/,/g, '').trim();
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round(n * 100);
}

export interface Duplicates {
  hiddenCount: number;
  items: { reason: 'SAME_FILE' | 'SAME_INVOICE' | 'SAME_DETAILS'; expenseId: string; merchant: string; amountMinor: number; expenseDate: string; status: string; sameSubmitter: boolean }[];
}

/** Flags that only carry a value for another flag's message, so they are not shown on their own. */
export const isHiddenFlag = (f: string) => f.startsWith('PRINTED_GSTIN:') || f.startsWith('EXPECTED_TOTAL:');

const rupees = (paise: number) => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The message for one flag. Adds what the receipt printed (GSTIN) or what the total should have been, when the reader gave it. */
export function describeFlag(flag: string, flags: string[], table: Record<string, string>, fallback: string): string {
  if (flag === 'INVALID_GSTIN') {
    const printed = flags.find((x) => x.startsWith('PRINTED_GSTIN:'))?.slice('PRINTED_GSTIN:'.length);
    const base = table[flag] ?? fallback;
    return printed
      ? `The GSTIN printed on the receipt, ${printed}, does not pass the official GSTIN check, so the field was left empty. If the receipt shows a different number, type it in. Otherwise leave it empty, or ask the shop for a corrected bill.`
      : base;
  }
  if (flag === 'TOTAL_MISMATCH') {
    const expected = Number(flags.find((x) => x.startsWith('EXPECTED_TOTAL:'))?.slice('EXPECTED_TOTAL:'.length));
    return Number.isFinite(expected)
      ? `The total on the receipt does not match its items plus tax (${rupees(expected)}). Please check the amount against the receipt.`
      : 'The total on the receipt does not match its items plus tax. Please check the amount against the receipt.';
  }
  return table[flag] ?? fallback;
}
