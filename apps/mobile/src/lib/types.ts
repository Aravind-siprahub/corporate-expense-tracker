import type { Tone } from '../ui';

export type OrgRole = 'EMPLOYEE' | 'MANAGER' | 'FINANCE_ADMIN';

export const ROLE_LABEL: Record<OrgRole, string> = {
  EMPLOYEE: 'Employee',
  MANAGER: 'Manager',
  FINANCE_ADMIN: 'Finance admin',
};

export interface Me {
  user: { id: string; email: string; name: string };
  organization: {
    id: string;
    name: string;
    role: OrgRole;
    memberId: string;
  } | null;
}

export interface OrgProfile {
  id: string;
  name: string;
  legalName: string | null;
  gstin: string | null;
  defaultCurrency: string;
  timezone: string;
  autoApproveEnabled: boolean;
}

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

export const EDITABLE_STATUSES: ExpenseStatus[] = [
  'DRAFT',
  'NEEDS_CONFIRMATION',
  'PENDING_APPROVAL',
  'PENDING_MANAGER_APPROVAL',
  'PENDING_FINANCE_APPROVAL',
  'NEEDS_CLARIFICATION',
];

export const ACTION_LABEL: Record<string, string> = {
  'expense.violation_waived': 'Policy violation waived',
  'department.created': 'Department created',
  'department.updated': 'Department updated',
  'department.deleted': 'Department deleted',
  'expense.created': 'Created',
  'expense.created_from_receipt': 'Created from scanned receipt',
  'expense.created_from_text': 'Created from chat message',
  'expense.confirmed': 'Confirmed by employee',
  'expense.updated': 'Edited',
  'expense.submitted': 'Submitted for approval',
  'expense.withdrawn': 'Withdrawn',
  'expense.routed': 'Sent for approval',
  'expense.manager_approved': 'Manager approved · sent to finance',
  'expense.reviewer_assigned': 'Approval reviewer assigned',
  'expense.approved': 'Approved',
  'expense.rejected': 'Rejected',
  'expense.clarification_requested': 'Question asked',
  'expense.auto_approved': 'Approved automatically',
  'expense.reimbursed': 'Reimbursed',
  'expense.discarded': 'Discarded',
  'expense.deleted': 'Deleted',
  'receipt.attached': 'Receipt attached',
  'expense.notified': 'Chat notice sent',
  'expense.notification_not_sent': 'Chat notice not sent',
  'expense.notification_unavailable': 'Chat notice not attempted',
  'expense.notification_failed': 'Chat notice not delivered',
  'reimbursements.exported': 'Reimbursements CSV exported',
  'reports.exported': 'Report CSV exported',
  'organization.updated': 'Organisation settings updated',
  'organization.retention_changed': 'Retention settings updated',
  'employee.invited': 'Employee invited',
  'employee.joined': 'Employee joined organisation',
  'employee.updated': 'Employee role or manager updated',
  'account.created': 'GL account created',
  'account.updated': 'GL account updated',
  'policy.created': 'Expense policy created',
  'policy.updated': 'Expense policy updated',
  'channel.linked': 'Chat channel linked',
  'channel.unlinked': 'Chat channel unlinked',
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
    reviewerName?: string;
  };
  if (t.action === 'expense.reimbursed') {
    const parts = [a.reference ? `Ref: ${a.reference}` : null, a.reimbursedAt ?? null].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : null;
  }
  if (t.action === 'expense.violation_waived') return a.reason ?? null;
  if (t.action === 'expense.reviewer_assigned') return a.reviewerName ? `Assigned to ${a.reviewerName}` : null;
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

export interface ReimbursementItem {
  expenseId: string;
  expenseReference: string;
  merchant: string;
  expenseDate: string;
  amountMinor: number;
  currency: string;
  paymentMethod: string;
  businessPurpose: string;
  glAccount: { id: string; code: string; name: string } | null;
  submitter: { id: string; name: string; email: string; employeeCode: string | null };
  status: 'PENDING' | 'REIMBURSED';
  reimbursedAt: string | null;
  reference: string | null;
  recordedBy: string | null;
}

export interface ReimbursementPage {
  items: ReimbursementItem[];
  page: number;
  limit: number;
  total: number;
  totalAmountMinor: number;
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
  aiExtractedJson?: {
    model?: string | null;
    fields?: Record<string, unknown>;
    suggestedAccount?: { code: string; reason: string; confidence: number } | null;
    flags?: string[];
  } | null;
  receipts?: ReceiptSummary[];
  reimbursement?: ReimbursementInfo | null;
  submittedAt: string | null;
  createdAt: string;
  updatedAt?: string;
  submitter: { id: string; name: string; email: string };
}

export interface ApprovalRecord {
  decision: 'APPROVED' | 'REJECTED' | 'NEEDS_CLARIFICATION';
  tier: 'MANAGER' | 'FINANCE' | 'SYSTEM';
  comment: string | null;
  decidedAt: string;
  decidedBy: string;
}

export type PolicySeverity = 'WARN' | 'REQUIRE_REVIEW' | 'BLOCK';

export type PolicyType =
  | 'PER_EXPENSE_LIMIT'
  | 'DAILY_LIMIT'
  | 'RECEIPT_REQUIRED_ABOVE'
  | 'GST_REQUIRED_ABOVE'
  | 'APPROVAL_THRESHOLD'
  | 'DUPLICATE_WINDOW';

export interface Violation {
  id?: string;
  waivedAt?: string | null;
  waiverReason?: string | null;
  policyName: string;
  policyVersion: number;
  code: string;
  message: string;
  severity: PolicySeverity;
}

export interface Duplicates {
  hiddenCount: number;
  items: {
    reason: 'SAME_FILE' | 'SAME_INVOICE' | 'SAME_DETAILS';
    expenseId: string;
    merchant: string;
    amountMinor: number;
    expenseDate: string;
    status: string;
    sameSubmitter: boolean;
  }[];
}

export interface ExpenseDetail extends ExpenseRow {
  approvalStage?: 'PENDING_MANAGER_APPROVAL' | 'PENDING_FINANCE_APPROVAL' | null;
  /** A short readable reference (EXP-XXXXXXXX), the same one WhatsApp messages use. */
  reference?: string;
  duplicates?: Duplicates;
  canDecide: boolean;
  canWaiveViolations?: boolean;
  waitingFor: string | null;
  noEligibleApprover: boolean;
  canRetryManagerReceipt?: boolean;
  approvals: ApprovalRecord[];
  policyCheck: {
    preview: boolean;
    blocked: boolean;
    violations: Violation[];
  };
  timeline: {
    at: string;
    action: string;
    actor: string;
    before: unknown;
    after: unknown;
  }[];
}

export interface ExpensePage {
  items: ExpenseRow[];
  page: number;
  limit: number;
  total: number;
}

export interface GlAccount {
  id: string;
  code: string;
  name: string;
  description: string | null;
  parentId: string | null;
  active: boolean;
  expenseCount: number;
}

export interface Policy {
  id: string;
  name: string;
  type: PolicyType;
  params: Record<string, number>;
  severity: PolicySeverity;
  glAccountId: string | null;
  glAccount: { code: string; name: string } | null;
  active: boolean;
  version: number;
}

export interface ApprovalQueueItem {
  overdue?: boolean;
  id: string;
  status: ExpenseStatus;
  merchant: string;
  expenseDate: string;
  amountMinor: number;
  businessPurpose: string;
  submittedAt: string | null;
  submitter: { id: string; name: string };
  flag: PolicySeverity | null;
  decision?: 'APPROVED' | 'REJECTED' | 'NEEDS_CLARIFICATION';
  comment?: string | null;
  decidedAt?: string;
}

export interface ApprovalQueuePage {
  items: ApprovalQueueItem[];
  page: number;
  limit: number;
  total: number;
}

export interface Person {
  departmentId: string | null;
  id: string;
  name: string;
  email: string;
  role: OrgRole;
  managerId: string | null;
  employeeCode: string | null;
  active: boolean;
}

export interface Invite {
  id: string;
  email: string;
  role: OrgRole;
  expiresAt: string;
}

export interface LinkedChannel {
  id: string;
  channel: 'WHATSAPP' | 'SLACK' | 'EMAIL' | 'CONSOLE';
  account: string;
  verifiedAt: string;
  /** Set up by the administrator (POC demo number): the app shows it as connected and offers no Disconnect. */
  managed?: boolean;
}

export interface AiAccuracy {
  confirmed: number;
  untouched: number;
  perField: Record<string, { compared: number; unchanged: number; pct: number | null }>;
  account: { suggested: number; accepted: number; pct: number | null };
}

export interface UploadReceiptResponse {
  id: string;
  status: 'PENDING' | 'DONE' | 'FAILED';
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  pageCount: number;
  message?: string;
}

export interface ExtractionResponse {
  id: string;
  status: 'PENDING' | 'DONE' | 'FAILED';
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  pageCount: number;
  expenseId: string | null;
  model: string | null;
  fields: {
    merchant: string | null;
    expenseDate: string | null;
    amountMinor: number | null;
    currency: string;
    supplierGstin: string | null;
    invoiceNumber: string | null;
    paymentMethod?: string | null;
    taxCgstMinor: number | null;
    taxSgstMinor: number | null;
    taxIgstMinor: number | null;
    taxTotalMinor: number | null;
  } | null;
  fieldConfidence: Record<string, number> | null;
  overallConfidence: number | null;
  suggestedAccount: {
    id: string;
    code: string;
    name: string;
    reason: string;
    confidence: number;
  } | null;
  flags: string[];
  message: string | null;
}

export const POLICY_TYPES: Record<
  PolicyType,
  {
    label: string;
    field: 'maxAmountMinor' | 'aboveMinor' | 'days';
    valueLabel: string;
    unit: 'inr' | 'days';
    help: string;
  }
> = {
  PER_EXPENSE_LIMIT: {
    label: 'Per-expense limit',
    field: 'maxAmountMinor',
    valueLabel: 'Maximum per expense (₹)',
    unit: 'inr',
    help: 'Flag or block a single expense above this amount.',
  },
  DAILY_LIMIT: {
    label: 'Daily total limit',
    field: 'maxAmountMinor',
    valueLabel: 'Maximum per day (₹)',
    unit: 'inr',
    help: "Counts the person's other submitted expenses on the same date.",
  },
  RECEIPT_REQUIRED_ABOVE: {
    label: 'Receipt required above',
    field: 'aboveMinor',
    valueLabel: 'Require a receipt above (₹)',
    unit: 'inr',
    help: 'An expense above this amount must have a receipt attached.',
  },
  GST_REQUIRED_ABOVE: {
    label: 'Supplier GSTIN required above',
    field: 'aboveMinor',
    valueLabel: 'Require GSTIN above (₹)',
    unit: 'inr',
    help: "An expense above this amount must include the supplier's 15-character GSTIN.",
  },
  APPROVAL_THRESHOLD: {
    label: 'Approval threshold',
    field: 'aboveMinor',
    valueLabel: 'Require human approval above (₹)',
    unit: 'inr',
    help: 'Above this amount a manager must approve (never auto-approved).',
  },
  DUPLICATE_WINDOW: {
    label: 'Possible duplicate check',
    field: 'days',
    valueLabel: 'Look within (days, 1 to 30)',
    unit: 'days',
    help: 'Flags the same person claiming the same amount at the same merchant within this many days.',
  },
};

export const SEVERITY_LABEL: Record<PolicySeverity, string> = {
  WARN: 'Warning',
  REQUIRE_REVIEW: 'Requires review',
  BLOCK: 'Block submission',
};

export const SEVERITY_HELP: Record<PolicySeverity, string> = {
  WARN: 'Shown on the expense, but does not stop automatic approval.',
  REQUIRE_REVIEW: 'Can be submitted, and a manager must review it (never approved automatically).',
  BLOCK: 'Cannot be submitted until the employee fixes it.',
};

/** Optional tax field: "" gives null, "180.50" gives 18050 paise, an invalid entry gives undefined. */
export function toMinorOptional(text: string): number | null | undefined {
  const t = text.replace(/,/g, '').trim();
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round(n * 100);
}

// ── Reports & Audit Log (Phase 17) ──

export type ReportKind = 'expenses' | 'gst' | 'by-account' | 'by-employee' | 'by-department' | 'violations';

export interface Department {
  id: string;
  name: string;
  costCentre: string | null;
}

export interface ReportByDepartment {
  totalAmountMinor: number;
  items: { departmentId: string | null; name: string; costCentre: string | null; count: number; amountMinor: number }[];
}

export interface ReportSummary {
  from: string;
  to: string;
  approvedCount: number;
  approvedAmountMinor: number;
  pendingApprovalCount: number;
  pendingApprovalAmountMinor: number;
  rejectedCount: number;
  rejectedAmountMinor: number;
  needsClarificationCount: number;
  reimbursement: {
    pendingCount: number;
    pendingAmountMinor: number;
    reimbursedCount: number;
    reimbursedAmountMinor: number;
  };
  violationCount: number;
}

export interface ReportTrend {
  months: {
    month: string;
    approvedAmountMinor: number;
    approvedCount: number;
    submittedCount: number;
  }[];
}

export interface ReportByAccount {
  from: string;
  to: string;
  totalAmountMinor: number;
  items: {
    glAccountId: string | null;
    code: string | null;
    name: string;
    count: number;
    amountMinor: number;
  }[];
}

export interface ReportByEmployee {
  from: string;
  to: string;
  totalAmountMinor: number;
  items: {
    memberId: string;
    name: string;
    email: string;
    employeeCode: string | null;
    count: number;
    amountMinor: number;
  }[];
}

export interface ReportViolations {
  from: string;
  to: string;
  total: number;
  byRule: {
    policyId: string;
    policyName: string;
    severity: PolicySeverity;
    count: number;
  }[];
  recent: {
    id: string;
    expenseId: string;
    expenseReference: string;
    expenseDate: string;
    merchant: string;
    submitterName: string;
    amountMinor: number;
    expenseStatus: ExpenseStatus;
    policyName: string;
    policyVersion: number;
    severity: PolicySeverity;
    message: string;
  }[];
}

export interface ReportGst {
  from: string;
  to: string;
  totals: {
    approvedCount: number;
    withGstinCount: number;
    totalGrossMinor: number;
    totalTaxableMinor: number;
    totalCgstMinor: number;
    totalSgstMinor: number;
    totalIgstMinor: number;
    totalTaxMinor: number;
  };
  items: {
    expenseId: string;
    expenseReference: string;
    expenseDate: string;
    merchant: string;
    submitterName: string;
    supplierGstin: string | null;
    invoiceNumber: string | null;
    accountCode: string | null;
    accountName: string | null;
    grossMinor: number;
    taxableMinor: number;
    cgstMinor: number;
    sgstMinor: number;
    igstMinor: number;
    totalTaxMinor: number;
    currency: string;
  }[];
}

export interface AuditVerifyResult {
  ok: boolean;
  entriesChecked: number;
  entriesBeforeChainStarted: number;
  problems: { id: string; problem: string }[];
}

export interface AuditLogItem {
  id: string;
  seq: number;
  createdAt: string;
  action: string;
  entityType: string;
  entityId: string;
  actor: { id: string; name: string; email: string } | null;
  ip: string | null;
  before: unknown;
  after: unknown;
  hashed: boolean;
}

export interface AuditLogPage {
  items: AuditLogItem[];
  page: number;
  limit: number;
  total: number;
}
