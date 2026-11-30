// Who decides an expense, and whether it needs a person at all. Plain functions: no database, no AI.
import type { OrgRole } from './lib';

export interface RoutingMember {
  id: string;
  managerId: string | null;
  active: boolean;
  role: OrgRole;
}

export type Route = { kind: 'AUTO' } | { kind: 'MANAGER'; approverId: string } | { kind: 'FINANCE' };

/**
 * The first active manager (or finance admin) above the submitter. A person who left, or who is only an
 * employee by role, is skipped and the search continues up the chain. Never the submitter.
 */
export function findManagerApprover(members: Map<string, RoutingMember>, submitterId: string): string | null {
  const seen = new Set<string>([submitterId]);
  let cur = members.get(submitterId)?.managerId ?? null;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const m = members.get(cur);
    if (!m) return null;
    if (m.active && (m.role === 'MANAGER' || m.role === 'FINANCE_ADMIN')) return m.id;
    cur = m.managerId;
  }
  return null;
}

export interface RouteInput {
  submitterId: string;
  members: Map<string, RoutingMember>;
  needsReview: boolean;
  anyThresholdExceeded: boolean;
  autoApproveEnabled: boolean;
  /** At least one approval threshold is configured and switched on. */
  hasActiveThreshold: boolean;
}

/**
 * Automatic approval happens only when ALL of these hold: it is switched on for the organisation, a threshold exists
 * (otherwise "below every threshold" would mean nothing), no rule needs a review, and no threshold is exceeded.
 * Everything else goes to the nearest manager above the submitter, or to the finance team when there is none.
 */
export function route(i: RouteInput): Route {
  if (i.autoApproveEnabled && i.hasActiveThreshold && !i.needsReview && !i.anyThresholdExceeded) return { kind: 'AUTO' };
  const manager = findManagerApprover(i.members, i.submitterId);
  return manager ? { kind: 'MANAGER', approverId: manager } : { kind: 'FINANCE' };
}

export type DecideCheck = { ok: true; tier: 'MANAGER' | 'FINANCE' } | { ok: false; reason: 'SELF' | 'NOT_APPROVER' };

/**
 * May this person decide this expense? Never their own. Otherwise: any finance admin, the person it was routed to,
 * or the submitter's current manager.
 */
export function canDecide(a: {
  actor: { id: string; role: OrgRole };
  submitterId: string;
  submitterManagerId: string | null;
  approverId: string | null;
}): DecideCheck {
  if (a.actor.id === a.submitterId) return { ok: false, reason: 'SELF' };
  if (a.actor.role === 'FINANCE_ADMIN') return { ok: true, tier: 'FINANCE' };
  if (a.actor.role === 'MANAGER' && (a.approverId === a.actor.id || a.submitterManagerId === a.actor.id)) {
    return { ok: true, tier: 'MANAGER' };
  }
  return { ok: false, reason: 'NOT_APPROVER' };
}
