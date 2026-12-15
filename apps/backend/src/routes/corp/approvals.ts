import { Router } from 'express';
import { z } from 'zod';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import { ApprovalQueueQuerySchema, DecisionSchema } from '@repo/validators';
import { HttpError, parse, requireOrg, requireRole, wrap } from '../../lib';
import { audit, clientIp } from '../../audit';
import { approvalStage, canDecide, decisionStatus } from '../../approvalRouting';
import { notifyDecision, notifyRouted } from '../../approvalService';
import { approvalReminderCutoff, notifyFinanceReview, notifyInApp } from '../../notifications';

export const approvals = Router();

const ACTION = {
  APPROVED: 'expense.approved',
  REJECTED: 'expense.rejected',
  NEEDS_CLARIFICATION: 'expense.clarification_requested',
} as const;

const AssignReviewerSchema = z.object({ memberId: z.string().min(1).max(80) }).strict();

approvals.post(
  '/corp/approvals/:expenseId/assign-reviewer',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const { memberId } = parse<z.infer<typeof AssignReviewerSchema>>(AssignReviewerSchema, req.body);
    const orgId = req.ctx.orgId!;
    await prisma.$transaction(async (tx) => {
      const expense = await tx.expense.findFirst({ where: { id: req.params.expenseId, organizationId: orgId }, include: { submitter: true } });
      if (!expense) throw new HttpError(404, 'Expense not found');
      const stage = approvalStage(expense.status, expense.submitter.role);
      if (!stage) throw new HttpError(409, 'Only pending expenses can be reassigned');
      const role = stage === 'PENDING_MANAGER_APPROVAL' ? 'MANAGER' : 'FINANCE_ADMIN';
      if (memberId === expense.submitterId) throw new HttpError(400, 'The submitter cannot review their own expense');
      const reviewer = await tx.orgMember.findFirst({
        where: { id: memberId, organizationId: orgId, active: true, role },
        select: { id: true, user: { select: { name: true } } },
      });
      if (!reviewer) throw new HttpError(400, `Choose an active ${role === 'MANAGER' ? 'manager' : 'finance admin'} from your organisation`);
      if (expense.approverId === reviewer.id) return;
      const updated = await tx.expense.updateMany({
        where: { id: expense.id, organizationId: orgId, status: expense.status, approverId: expense.approverId, updatedAt: expense.updatedAt },
        data: { approverId: reviewer.id },
      });
      if (!updated.count) throw new HttpError(409, 'This expense changed. Reload it and try again.');
      await notifyInApp(tx, expense, [reviewer.id], 'ROUTED');
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'expense.reviewer_assigned',
        entityType: 'Expense',
        entityId: expense.id,
        before: { approverId: expense.approverId },
        after: { approverId: reviewer.id, reviewerName: reviewer.user.name, stage, actorRole: req.ctx.role },
        ip: clientIp(req),
      });
    });
    res.status(204).end();
  }),
);

const itemInclude = {
  submitter: { include: { user: { select: { name: true } } } },
  violations: { where: { waivedAt: null }, select: { severity: true } },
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

async function pendingApprovalWhere(orgId: string, reviewerId: string, role: 'MANAGER' | 'FINANCE_ADMIN'): Promise<Prisma.ExpenseWhereInput> {
  const [schema] = await prisma.$queryRaw<{ managerStage: boolean; financeStage: boolean }[]>`
    SELECT
      EXISTS (SELECT 1 FROM pg_enum WHERE enumtypid = '"ExpenseStatus"'::regtype AND enumlabel = 'PENDING_MANAGER_APPROVAL') AS "managerStage",
      EXISTS (SELECT 1 FROM pg_enum WHERE enumtypid = '"ExpenseStatus"'::regtype AND enumlabel = 'PENDING_FINANCE_APPROVAL') AS "financeStage"
  `;
  const where = { organizationId: orgId, submitterId: { not: reviewerId } };
  if (role === 'MANAGER') {
    return {
      ...where,
      approverId: reviewerId,
      OR: [
        { status: 'PENDING_APPROVAL', submitter: { role: 'EMPLOYEE' } },
        ...(schema?.managerStage ? [{ status: 'PENDING_MANAGER_APPROVAL' as const }] : []),
      ],
    };
  }
  return {
    ...where,
    AND: [
      { OR: [{ approverId: null }, { approverId: reviewerId }] },
      { OR: [
        { status: 'PENDING_APPROVAL', submitter: { role: { not: 'EMPLOYEE' } } },
        ...(schema?.financeStage ? [{ status: 'PENDING_FINANCE_APPROVAL' as const }] : []),
      ] },
    ],
  };
}

// ── The queue ───────────────────────────────────────────────────────────────
// view=pending: only expenses the caller can act on, with newest submissions first for managers.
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

    const reviewerRole = req.ctx.role === 'MANAGER' ? 'MANAGER' : 'FINANCE_ADMIN';
    const where = await pendingApprovalWhere(orgId, me, reviewerRole);
    const orderBy: Prisma.ExpenseOrderByWithRelationInput[] = req.ctx.role === 'MANAGER'
      ? [{ submittedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'desc' }]
      : [{ submittedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }];
    const [total, rows] = await Promise.all([
      prisma.expense.count({ where }),
      prisma.expense.findMany({
        where,
        include: itemInclude,
        orderBy,
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
    ]);
    const cutoff = approvalReminderCutoff();
    res.json({
      items: rows.map((expense) => ({
        ...item(expense),
        overdue: expense.submittedAt != null && expense.submittedAt < cutoff,
      })),
      page: q.page, limit: q.limit, total,
    });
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
    const body = parse<{ decision: keyof typeof ACTION; comment?: string }>(DecisionSchema, req.body);
    const orgId = req.ctx.orgId!;
    const me = req.ctx.memberId!;

    const { updated, handedToFinance, reviewerName } = await prisma.$transaction(async (tx) => {
      const reviewer = await tx.orgMember.findFirst({
        where: { id: me, organizationId: orgId, active: true, role: req.ctx.role },
        select: { role: true, user: { select: { name: true } } },
      });
      if (!reviewer) throw new HttpError(403, 'Your review permissions have changed. Refresh and try again.');
      const e = await tx.expense.findFirst({
        where: { id: req.params.expenseId, organizationId: orgId },
        include: { submitter: true, receipts: { take: 1, select: { id: true } } },
      });
      if (!e) throw new HttpError(404, 'Expense not found');
      const stage = approvalStage(e.status, e.submitter.role);
      if (e.submitterId === me) throw new HttpError(403, 'You cannot approve your own expense');
      if (!stage) throw new HttpError(409, 'This expense is not waiting for approval');
      const check = canDecide({
        actor: { id: me, role: reviewer.role },
        submitterId: e.submitterId,
        stage,
        approverId: e.approverId,
      });
      if (!check.ok) {
        if (reviewer.role === 'FINANCE_ADMIN') {
          if (stage === 'PENDING_MANAGER_APPROVAL') throw new HttpError(403, 'This expense must be decided by the assigned manager');
          throw new HttpError(403, 'This expense is assigned to another finance reviewer');
        }
        throw new HttpError(404, 'Expense not found');
      }
      const status = decisionStatus(body.decision, check.tier, e.receipts.length > 0);
      const handedToFinance = status === 'PENDING_FINANCE_APPROVAL';

      // The status guard makes two people deciding at the same moment safe: only the first one wins.
      const r = await tx.expense.updateMany({
        where: { id: e.id, organizationId: orgId, status: e.status, approverId: e.approverId, updatedAt: e.updatedAt },
        data: { status, approverId: null },
      });
      if (!r.count) throw new HttpError(409, 'Someone else has already decided this expense');
      await notifyInApp(tx, e, [e.submitterId], handedToFinance ? 'MANAGER_APPROVED' : body.decision);
      if (handedToFinance) await notifyFinanceReview(tx, e, 'FINANCE_REVIEW');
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
        action: handedToFinance ? 'expense.manager_approved' : ACTION[body.decision],
        entityType: 'Expense',
        entityId: e.id,
        before: { status: e.status },
        after: { status, tier: check.tier, actorRole: reviewer.role, comment: body.comment || null },
        ip: clientIp(req),
      });
      const updated = await tx.expense.findUniqueOrThrow({ where: { id: e.id } });
      return { updated, handedToFinance, reviewerName: reviewer.user.name };
    });

    if (handedToFinance) {
      void notifyRouted(orgId, updated.id, { kind: 'FINANCE' }, false);
    } else {
      void notifyDecision(orgId, updated.id, body.decision, body.comment || null, reviewerName);
    }
    res.json({ id: updated.id, status: updated.status });
  }),
);
