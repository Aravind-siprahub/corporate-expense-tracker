// Expense lifecycle as pure functions (no database), so the rules are easy to test and to reuse from every channel.
//
// Employee submissions start at manager review and move to finance after manager approval.
// Manager submissions start at finance review. Either review stage can reject or request clarification.
// PENDING_APPROVAL is the legacy status and is also used within the submission transaction before routing.
// APPROVED, REJECTED and WITHDRAWN are final.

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

const NEXT: Record<ExpenseStatus, ExpenseStatus[]> = {
  DRAFT: ['PENDING_APPROVAL', 'WITHDRAWN'],
  NEEDS_CONFIRMATION: ['PENDING_APPROVAL', 'WITHDRAWN'],
  PENDING_APPROVAL: ['PENDING_MANAGER_APPROVAL', 'PENDING_FINANCE_APPROVAL', 'APPROVED', 'REJECTED', 'NEEDS_CLARIFICATION', 'WITHDRAWN'],
  PENDING_MANAGER_APPROVAL: ['PENDING_FINANCE_APPROVAL', 'REJECTED', 'NEEDS_CLARIFICATION', 'WITHDRAWN'],
  PENDING_FINANCE_APPROVAL: ['APPROVED', 'REJECTED', 'NEEDS_CLARIFICATION', 'WITHDRAWN'],
  NEEDS_CLARIFICATION: ['PENDING_APPROVAL', 'WITHDRAWN'],
  APPROVED: [],
  REJECTED: [],
  WITHDRAWN: [],
};

export const canTransition = (from: ExpenseStatus, to: ExpenseStatus) => NEXT[from].includes(to);

/** The owner may edit while the expense is not final. */
export const PENDING_STATUSES = ['PENDING_APPROVAL', 'PENDING_MANAGER_APPROVAL', 'PENDING_FINANCE_APPROVAL'] as const;
export const isPendingApproval = (status: ExpenseStatus) => PENDING_STATUSES.some((pending) => pending === status);
export const EDITABLE: ExpenseStatus[] = ['DRAFT', 'NEEDS_CONFIRMATION', ...PENDING_STATUSES, 'NEEDS_CLARIFICATION'];
export const canEdit = (s: ExpenseStatus) => EDITABLE.includes(s);

/** Fields used to identify material changes in an expense. */
export const KEY_FIELDS = ['merchant', 'expenseDate', 'amountMinor', 'glAccountId'] as const;

export const isSubmitted = (s: ExpenseStatus) => isPendingApproval(s) || s === 'NEEDS_CLARIFICATION';

/**
 * An edit to a submitted expense runs approval routing again in the same transaction.
 */
export function statusAfterEdit(current: ExpenseStatus): ExpenseStatus {
  if (isSubmitted(current)) return 'PENDING_APPROVAL';
  return current;
}

export const keyFieldsChanged = (changedFields: string[]) =>
  changedFields.some((f) => (KEY_FIELDS as readonly string[]).includes(f));
