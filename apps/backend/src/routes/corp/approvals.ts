import { Router } from 'express';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import { ApprovalQueueQuerySchema, DecisionSchema } from '@repo/validators';
import { HttpError, parse, requireOrg, requireRole, wrap } from '../../lib';
import { audit, clientIp } from '../../audit';
import { canDecide } from '../../approvalRouting';
import { notifyDecision } from '../../approvalService';
import { notifyInApp } from '../../notifications';

export const approvals = Router();

const STATUS_AFTER = { APPROVED: 'APPROVED', REJECTED: 'REJECTED', NEEDS_CLARIFICATION: 'NEEDS_CLARIFICATION' } as const;
const ACTION = {
  APPROVED: 'expense.approved',
  REJECTED: 'expense.rejected',
  NEEDS_CLARIFICATION: 'expense.clarification_requested',
} as const;

const itemInclude = {
  submitter: { include: { user: { select: { name: true } } } },
  violations: { select: { severity: true } },
} as const;
type ItemRow = Prisma.ExpenseGetPayload<{ include: typeof itemInclude }>;

const item = (e: ItemRow) => ({
  id: e.id,
  status: e.status,
  merchant: e.merchant,
  expenseDate: e.expenseDate.toISOString().slice(0, 10),
  amountMinor: e.amountMinor,
  businessPurpose: e.businessPurpose,
  submittedAt: e.submittedAt,
  submitter: { id: e.submitterId, name: e.submitter.user.name },
  // Highest severity among the rules this expense broke, so the queue can show a flag. null = none.
  flag: e.violations.some((v) => v.severity === 'BLOCK')
    ? 'BLOCK'
    : e.violations.some((v) => v.severity === 'REQUIRE_REVIEW')
      ? 'REQUIRE_REVIEW'
      : e.violations.length > 0
        ? 'WARN'
        : null,
});

// ── The queue ───────────────────────────────────────────────────────────────
// view=pending: what is waiting for me, oldest first. Managers see what was routed to them or belongs to their
// direct reports; finance admins see everything waiting (except their own expenses, which they cannot approve).
// view=decided: what I have decided myself, newest first.
approvals.get(
  '/corp/approvals',
  requireOrg,
  requireRole('MANAGER', 'FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const q = parse<{ view: 'pending' | 'decided'; page: number; limit: number }>(ApprovalQueueQuerySchema, req.query);
    const orgId = req.ctx.orgId!;
    const me = req.ctx.memberId!;

    if (q.view === 'decided') {
      const where = { organizationId: orgId, approverId: me };
      const [total, rows] = await Promise.all([
        prisma.approval.count({ where }),
        prisma.approval.findMany({ where, orderBy: { decidedAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit }),
      ]);
      const expenses = await prisma.expense.findMany({
        where: { organizationId: orgId, id: { in: rows.map((r) => r.expenseId) } },
        include: itemInclude,
      });
      const byId = new Map(expenses.map((e) => [e.id, e]));
      res.json({
        items: rows.flatMap((r) => {
          const e = byId.get(r.expenseId);
          return e ? [{ ...item(e), decision: r.decision, comment: r.comment, decidedAt: r.decidedAt }] : [];
        }),
        page: q.page,
        limit: q.limit,
        total,
      });
      return;
    }

    const where: Prisma.ExpenseWhereInput = {
      organizationId: orgId,
      status: 'PENDING_APPROVAL',
      submitterId: { not: me },
      ...(req.ctx.role === 'MANAGER' ? { OR: [{ approverId: me }, { submitter: { managerId: me } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.expense.count({ where }),
      prisma.expense.findMany({
        where,
        include: itemInclude,
        orderBy: [{ submittedAt: 'asc' }, { createdAt: 'asc' }],
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
    ]);
    res.json({ items: rows.map(item), page: q.page, limit: q.limit, total });
  }),
);

// ── Decide ──────────────────────────────────────────────────────────────────
// Approve, reject (reason required) or ask a question (reason required). Never your own expense. Each decision is
// an insert-only record and an audit entry.
approvals.post(
  '/corp/approvals/:expenseId/decision',
  requireOrg,
  requireRole('MANAGER', 'FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const body = parse<{ decision: keyof typeof STATUS_AFTER; comment?: string }>(DecisionSchema, req.body);
    const orgId = req.ctx.orgId!;
    const me = req.ctx.memberId!;

    const updated = await prisma.$transaction(async (tx) => {
      const e = await tx.expense.findFirst({
        where: { id: req.params.expenseId, organizationId: orgId },
        include: { submitter: true },
      });
      if (!e) throw new HttpError(404, 'Expense not found');
      const check = canDecide({
        actor: { id: me, role: req.ctx.role! },
        submitterId: e.submitterId,
        submitterManagerId: e.submitter.managerId,
        approverId: e.approverId,
      });
      if (!check.ok) {
        if (check.reason === 'SELF') throw new HttpError(403, 'You cannot approve your own expense');
        throw new HttpError(404, 'Expense not found'); // a manager who has nothing to do with it should not learn it exists
      }
      if (e.status !== 'PENDING_APPROVAL') throw new HttpError(409, 'This expense is not waiting for approval');

      // The status guard makes two people deciding at the same moment safe: only the first one wins.
      const r = await tx.expense.updateMany({
        where: { id: e.id, organizationId: orgId, status: 'PENDING_APPROVAL' },
        data: { status: STATUS_AFTER[body.decision] },
      });
      if (!r.count) throw new HttpError(409, 'Someone else has already decided this expense');
      await notifyInApp(tx, e, [e.submitterId], body.decision);
      await tx.approval.create({
        data: {
          organizationId: orgId,
          expenseId: e.id,
          approverId: me,
          tier: check.tier,
          decision: body.decision,
          comment: body.comment || null,
        },
      });
      await audit(tx, {
        orgId,
        actorId: me,
        action: ACTION[body.decision],
        entityType: 'Expense',
        entityId: e.id,
        before: { status: 'PENDING_APPROVAL' },
        after: { status: STATUS_AFTER[body.decision], tier: check.tier, comment: body.comment || null },
        ip: clientIp(req),
      });
      return tx.expense.findUniqueOrThrow({ where: { id: e.id } });
    });

    const who = await prisma.user.findUniqueOrThrow({ where: { id: req.ctx.userId }, select: { name: true } });
    void notifyDecision(orgId, updated.id, body.decision, body.comment || null, who.name);
    res.json({ id: updated.id, status: updated.status });
  }),
);
