// Database side of policies: loads the rules and the facts about an expense, runs the pure engine, and stores results.
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import { HttpError } from './lib';
import { evaluate, type Evaluation, type ExpenseFacts, type PolicyRule } from './policyEngine';

type Db = Prisma.TransactionClient | typeof prisma;

/** Expenses that count towards daily totals and duplicate checks: real claims, not drafts, withdrawn or rejected ones. */
const LIVE_STATUSES = ['NEEDS_CONFIRMATION', 'PENDING_APPROVAL', 'NEEDS_CLARIFICATION', 'APPROVED'] as const;
const MAX_WINDOW_DAYS = 30;

export async function loadRules(db: Db, organizationId: string, onlyId?: string): Promise<PolicyRule[]> {
  const rows = await db.policy.findMany({ where: { organizationId, ...(onlyId ? { id: onlyId } : {}) } });
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    type: p.type,
    params: p.params as Record<string, number>,
    severity: p.severity,
    glAccountId: p.glAccountId,
    // When testing one rule on purpose, it runs even if switched off.
    active: onlyId ? true : p.active,
    version: p.version,
  }));
}

/** id -> parent id for the whole chart (it is small), so account chains are cheap to compute. */
async function accountParents(db: Db, organizationId: string): Promise<Map<string, string | null>> {
  const rows = await db.glAccount.findMany({ where: { organizationId }, select: { id: true, parentId: true } });
  return new Map(rows.map((r) => [r.id, r.parentId]));
}

function chainOf(parents: Map<string, string | null>, accountId: string | null): string[] {
  const chain: string[] = [];
  let cur = accountId;
  for (let hops = 0; cur && hops < 100 && !chain.includes(cur); hops++) {
    chain.push(cur);
    cur = parents.get(cur) ?? null;
  }
  return chain;
}

export interface ExpenseInput {
  amountMinor: number;
  expenseDate: string; // YYYY-MM-DD
  merchant: string;
  supplierGstin: string | null;
  glAccountId: string | null;
}

/**
 * Checks one expense against the organisation's rules. `submitterId` is the person whose other expenses count
 * (daily totals, duplicates). `excludeExpenseId` leaves the expense itself out of "others" and counts any receipts
 * attached to that expense when `receiptCount` is not explicitly provided.
 */
export async function checkExpense(
  db: Db,
  organizationId: string,
  e: ExpenseInput,
  opts: { submitterId?: string | null; excludeExpenseId?: string | null; receiptCount?: number; onlyRuleId?: string } = {},
): Promise<Evaluation> {
  const rules = await loadRules(db, organizationId, opts.onlyRuleId);
  if (rules.length === 0) return { violations: [], thresholds: [], blocked: false, needsReview: false };

  let receiptCount = opts.receiptCount;
  if (receiptCount === undefined) {
    if (opts.excludeExpenseId) {
      receiptCount = await db.receipt.count({ where: { organizationId, expenseId: opts.excludeExpenseId } });
    } else {
      receiptCount = 0;
    }
  }

  const parents = await accountParents(db, organizationId);
  let others: ExpenseFacts['others'] = [];
  if (opts.submitterId) {
    const centre = new Date(`${e.expenseDate}T00:00:00.000Z`);
    const from = new Date(centre.getTime() - MAX_WINDOW_DAYS * 86_400_000);
    const to = new Date(centre.getTime() + MAX_WINDOW_DAYS * 86_400_000);
    const rows = await db.expense.findMany({
      where: {
        organizationId,
        submitterId: opts.submitterId,
        status: { in: [...LIVE_STATUSES] },
        expenseDate: { gte: from, lte: to },
        ...(opts.excludeExpenseId ? { id: { not: opts.excludeExpenseId } } : {}),
      },
      select: { id: true, expenseDate: true, amountMinor: true, merchant: true, glAccountId: true },
    });
    others = rows.map((r) => ({
      id: r.id,
      expenseDate: r.expenseDate.toISOString().slice(0, 10),
      amountMinor: r.amountMinor,
      merchant: r.merchant,
      accountChain: chainOf(parents, r.glAccountId),
    }));
  }
  return evaluate(rules, {
    amountMinor: e.amountMinor,
    expenseDate: e.expenseDate,
    merchant: e.merchant,
    supplierGstin: e.supplierGstin,
    receiptCount,
    accountChain: chainOf(parents, e.glAccountId),
    others,
  });
}

/** Submission is refused when a BLOCK rule is broken. The message lists every problem found. */
export function assertNotBlocked(ev: Evaluation) {
  if (!ev.blocked) return;
  throw new HttpError(422, 'This expense breaks a company rule, so it cannot be submitted.', {
    violations: ev.violations.map(publicViolation),
  });
}

export const publicViolation = (v: { policyName: string; policyVersion: number; code: string; message: string; severity: string }) => ({
  policyName: v.policyName,
  policyVersion: v.policyVersion,
  code: v.code,
  message: v.message,
  severity: v.severity,
});

/** Replaces the stored check results of an expense with a fresh evaluation (inside the caller's transaction). */
export async function replaceViolations(tx: Prisma.TransactionClient, organizationId: string, expenseId: string, ev: Evaluation) {
  await tx.policyViolation.deleteMany({ where: { organizationId, expenseId } });
  if (ev.violations.length === 0) return;
  await tx.policyViolation.createMany({
    data: ev.violations.map((v) => ({
      organizationId,
      expenseId,
      policyId: v.policyId,
      policyName: v.policyName,
      policyVersion: v.policyVersion,
      ruleSnapshot: v.ruleSnapshot as unknown as Prisma.InputJsonValue,
      code: v.code,
      message: v.message,
      severity: v.severity,
    })),
  });
}
