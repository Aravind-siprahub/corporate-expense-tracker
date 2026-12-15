// Who decides an expense, and whether it needs a person at all. Plain functions: no database, no AI.
import type { OrgRole } from './lib';

export interface RoutingMember {
  id: string;
  managerId: string | null;
  active: boolean;
  role: OrgRole;
}

export type Route = { kind: 'AUTO'; reason?: 'SOLE_FINANCE_ADMIN' | 'MANAGER_RECEIPT' } | { kind: 'MANAGER'; approverId: string | null } | { kind: 'FINANCE' };

/**
 * Find the first active manager above the submitter. Finance admins cannot fill the manager stage.
 */
export function findManagerApprover(members: Map<string, RoutingMember>, submitterId: string): string | null {
  const seen = new Set<string>([submitterId]);
  let cur = members.get(submitterId)?.managerId ?? null;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const m = members.get(cur);
    if (!m) return null;
    if (m.active && m.role === 'MANAGER') return m.id;
    cur = m.managerId;
  }
  return null;
}

export interface RouteInput {
  submitterId: string;
  members: Map<string, RoutingMember>;
  hasReceipt?: boolean;
  needsReview: boolean;
  anyThresholdExceeded: boolean;
  autoApproveEnabled: boolean;
  /** At least one approval threshold is configured and switched on. */
  hasActiveThreshold: boolean;
}

/**
 * Manager receipts are approved by the system after the normal submission validation.
 */
export function route(i: RouteInput): Route {
  const submitter = i.members.get(i.submitterId);
  if (!submitter || submitter.role === 'EMPLOYEE') {
    return { kind: 'MANAGER', approverId: findManagerApprover(i.members, i.submitterId) };
  }
  if (submitter.role === 'MANAGER') return i.hasReceipt ? { kind: 'AUTO', reason: 'MANAGER_RECEIPT' } : { kind: 'FINANCE' };
  const clean = !i.needsReview && !i.anyThresholdExceeded;
  if (clean && i.autoApproveEnabled && i.hasActiveThreshold) return { kind: 'AUTO' };
  if (clean && submitter.active &&
    !Array.from(i.members.values()).some((member) =>
      member.id !== i.submitterId && member.active && member.role === 'FINANCE_ADMIN'
    )) {
    return { kind: 'AUTO', reason: 'SOLE_FINANCE_ADMIN' };
  }
  return { kind: 'FINANCE' };
}

export type DecideCheck = { ok: true; tier: 'MANAGER' | 'FINANCE' } | { ok: false; reason: 'SELF' | 'NOT_APPROVER' };

export type ApprovalStage = 'PENDING_MANAGER_APPROVAL' | 'PENDING_FINANCE_APPROVAL';

export function decisionStatus(
  decision: 'APPROVED' | 'REJECTED' | 'NEEDS_CLARIFICATION',
  tier: 'MANAGER' | 'FINANCE',
  hasReceipt: boolean,
) {
  return decision === 'APPROVED' && tier === 'MANAGER' && !hasReceipt ? 'PENDING_FINANCE_APPROVAL' : decision;
}

export function approvalStage(status: string, submitterRole: OrgRole): ApprovalStage | null {
  if (status === 'PENDING_MANAGER_APPROVAL' || status === 'PENDING_FINANCE_APPROVAL') return status;
  if (status === 'PENDING_APPROVAL') return submitterRole === 'EMPLOYEE' ? 'PENDING_MANAGER_APPROVAL' : 'PENDING_FINANCE_APPROVAL';
  return null;
}

/** The stage and assignment determine who can decide. The submitter can never decide. */
export function canDecide(a: {
  actor: { id: string; role: OrgRole };
  submitterId: string;
  stage: ApprovalStage | null;
  approverId: string | null;
}): DecideCheck {
  if (a.actor.id === a.submitterId) return { ok: false, reason: 'SELF' };
  if (a.stage === 'PENDING_FINANCE_APPROVAL' && a.actor.role === 'FINANCE_ADMIN' &&
    (!a.approverId || a.approverId === a.actor.id)) return { ok: true, tier: 'FINANCE' };
  if (a.stage === 'PENDING_MANAGER_APPROVAL' && a.actor.role === 'MANAGER' && a.approverId === a.actor.id) {
    return { ok: true, tier: 'MANAGER' };
  }
  return { ok: false, reason: 'NOT_APPROVER' };
}
