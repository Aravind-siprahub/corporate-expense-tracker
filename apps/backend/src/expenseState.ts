// Expense lifecycle as pure functions (no database), so the rules are easy to test and to reuse from every channel.
//
//   DRAFT ──submit──▶ PENDING_APPROVAL ──▶ APPROVED | REJECTED | NEEDS_CLARIFICATION
//   NEEDS_CONFIRMATION (AI draft awaiting the employee) ──confirm──▶ PENDING_APPROVAL
//   NEEDS_CLARIFICATION ──employee edits / re-submits──▶ PENDING_APPROVAL
//   DRAFT | NEEDS_CONFIRMATION | PENDING_APPROVAL | NEEDS_CLARIFICATION ──withdraw──▶ WITHDRAWN
// APPROVED, REJECTED and WITHDRAWN are final.

export type ExpenseStatus =
  | 'DRAFT'
  | 'NEEDS_CONFIRMATION'
  | 'PENDING_APPROVAL'
  | 'NEEDS_CLARIFICATION'
  | 'APPROVED'
  | 'REJECTED'
  | 'WITHDRAWN';

const NEXT: Record<ExpenseStatus, ExpenseStatus[]> = {
  DRAFT: ['PENDING_APPROVAL', 'WITHDRAWN'],
  NEEDS_CONFIRMATION: ['PENDING_APPROVAL', 'WITHDRAWN'],
  PENDING_APPROVAL: ['APPROVED', 'REJECTED', 'NEEDS_CLARIFICATION', 'WITHDRAWN'],
  NEEDS_CLARIFICATION: ['PENDING_APPROVAL', 'WITHDRAWN'],
  APPROVED: [],
  REJECTED: [],
  WITHDRAWN: [],
};

export const canTransition = (from: ExpenseStatus, to: ExpenseStatus) => NEXT[from].includes(to);

/** The owner may edit while the expense is not final. */
export const EDITABLE: ExpenseStatus[] = ['DRAFT', 'NEEDS_CONFIRMATION', 'PENDING_APPROVAL', 'NEEDS_CLARIFICATION'];
export const canEdit = (s: ExpenseStatus) => EDITABLE.includes(s);

/** Changing any of these on a submitted expense sends it back for approval and is audited. */
export const KEY_FIELDS = ['merchant', 'expenseDate', 'amountMinor', 'glAccountId'] as const;

export const isSubmitted = (s: ExpenseStatus) => s === 'PENDING_APPROVAL' || s === 'NEEDS_CLARIFICATION';

/**
 * What status does an edit leave behind? A submitted expense stays (or goes back to) PENDING_APPROVAL: a manager's
 * clarification request is answered by editing. A draft stays a draft.
 */
export function statusAfterEdit(current: ExpenseStatus): ExpenseStatus {
  if (current === 'NEEDS_CLARIFICATION' || current === 'PENDING_APPROVAL') return 'PENDING_APPROVAL';
  return current;
}

export const keyFieldsChanged = (changedFields: string[]) =>
  changedFields.some((f) => (KEY_FIELDS as readonly string[]).includes(f));
