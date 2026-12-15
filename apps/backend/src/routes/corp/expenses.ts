import { Router, type Request } from 'express';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import {
  CreateExpenseFromReceiptSchema,
  CreateExpenseInputSchema,
  ExpenseListQuerySchema,
  UpdateExpenseInputSchema,
} from '@repo/validators';
import { HttpError, parse, requireOrg, requireRole, wrap } from '../../lib';
import { audit, clientIp } from '../../audit';
import { visibleMemberIds } from '../../rbac';
import { findDuplicates, shapeForViewer } from '../../duplicates';
import { expenseRef } from '../../pipeline/interactive';
import { assertNotBlocked, checkExpense, publicViolation, replaceViolations } from '../../policyService';
import type { Evaluation } from '../../policyEngine';
import { applyRouting, notifyRouted } from '../../approvalService';
import { approvalStage, canDecide, type Route } from '../../approvalRouting';
import { canTransition, PENDING_STATUSES, type ExpenseStatus } from '../../expenseState';
import {
  assertAccountUsable,
  assertNotFuture,
  canRetryManagerReceipt,
  createFromReceipt,
  discardExpense,
  editExpense,
  expenseInclude,
  expenseSnapshot,
  expenseView,
  submitExpense,
  toDate,
  dayString,
  type Actor,
  type ExpenseRow,
} from '../../expenseService';

export const expenses = Router();

const include = expenseInclude;
type Row = ExpenseRow;
const view = expenseView;
const snapshot = expenseSnapshot;

/** The logged-in user as the service layer's Actor. */
const actorOf = (req: Request): Actor => ({
  orgId: req.ctx.orgId!,
  memberId: req.ctx.memberId!,
  userId: req.ctx.userId,
  role: req.ctx.role!,
  ip: clientIp(req),
});

/** Loads an expense the caller may see in their organisation, or throws 404 (the same answer for "not yours" and "does not exist"). */
/**
 * Which expenses the caller may see: finance admins all; everyone else their own, a manager's direct reports',
 * and anything routed to them for approval.
 */
async function visibility(req: Request): Promise<Prisma.ExpenseWhereInput> {
  const ids = await visibleMemberIds(req.ctx);
  if (!ids) return {};
  return { OR: [{ submitterId: { in: ids } }, { approverId: req.ctx.memberId }] };
}

async function loadVisible(req: Request, id: string): Promise<Row> {
  const vis = await visibility(req);
  const e = await prisma.expense.findFirst({
    where: { id, organizationId: req.ctx.orgId, AND: [vis] },
    include,
  });
  if (!e && req.ctx.role === 'MANAGER') {
    const reviewed = await prisma.approval.findFirst({
      where: { expenseId: id, organizationId: req.ctx.orgId, approverId: req.ctx.memberId, tier: 'MANAGER' },
      select: { id: true },
    });
    if (reviewed) {
      const expense = await prisma.expense.findFirst({ where: { id, organizationId: req.ctx.orgId }, include });
      if (expense) return expense;
    }
  }
  if (!e) throw new HttpError(404, 'Expense not found');
  return e;
}

function assertOwner(req: Request, e: Row) {
  if (e.submitterId !== req.ctx.memberId) {
    throw new HttpError(403, 'Only the person who submitted this expense can change it');
  }
}

// ── List ────────────────────────────────────────────────────────────────────
// Employees see their own; managers their own and their direct reports'; finance admins everyone's.
// scope=mine narrows managers and finance admins to their own expenses.
expenses.get(
  '/corp/expenses',
  requireOrg,
  wrap(async (req, res) => {
    const q = parse<{
      status?: ExpenseStatus;
      from?: string;
      to?: string;
      q?: string;
      scope: 'mine' | 'all';
      page: number;
      limit: number;
    }>(ExpenseListQuerySchema, req.query);
    const vis = await visibility(req);
    const where: Prisma.ExpenseWhereInput = {
      organizationId: req.ctx.orgId,
      ...(q.scope === 'mine' ? { submitterId: req.ctx.memberId } : { AND: [vis] }),
      ...(q.status ? { status: q.status === 'PENDING_APPROVAL' ? { in: [...PENDING_STATUSES] } : q.status } : {}),
      ...(q.from || q.to
        ? { expenseDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } }
        : {}),
      ...(q.q
        ? {
            OR: [
              { merchant: { contains: q.q, mode: 'insensitive' } },
              { businessPurpose: { contains: q.q, mode: 'insensitive' } },
              { invoiceNumber: { contains: q.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.expense.count({ where }),
      prisma.expense.findMany({
        where,
        include,
        orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }],
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
    ]);
    res.json({ items: rows.map(view), page: q.page, limit: q.limit, total });
  }),
);

// ── Create (draft, or submit straight away) ─────────────────────────────────
expenses.post(
  '/corp/expenses',
  requireOrg,
  wrap(async (req, res) => {
    const { submit, requestId, ...body } = parse<
      ReturnType<typeof CreateExpenseInputSchema.parse> & { submit?: boolean }
    >(CreateExpenseInputSchema, req.body);
    const orgId = req.ctx.orgId!;
    const memberId = req.ctx.memberId!;
    const sourceMessageId = requestId ? `manual:${memberId}:${requestId}` : null;
    const findReplay = () => sourceMessageId
      ? prisma.expense.findFirst({
          where: { organizationId: orgId, submitterId: memberId, sourceChannel: 'APP', sourceMessageId },
          include,
        })
      : null;
    const previous = await findReplay();
    if (previous) {
      res.status(200).json(view(previous));
      return;
    }
    await assertNotFuture(orgId, body.expenseDate);
    if (body.glAccountId) await assertAccountUsable(orgId, body.glAccountId);
    const status: ExpenseStatus = submit ? 'PENDING_APPROVAL' : 'DRAFT';

    // Company rules are checked when an expense is submitted. A BLOCK rule refuses the submission (nothing is saved).
    let evaluation: Evaluation | null = null;
    if (submit) {
      evaluation = await checkExpense(
        prisma,
        orgId,
        { amountMinor: body.amountMinor, expenseDate: body.expenseDate, merchant: body.merchant, supplierGstin: body.supplierGstin ?? null, glAccountId: body.glAccountId ?? null },
        { submitterId: req.ctx.memberId },
      );
      assertNotBlocked(evaluation);
    }

    let plan: Route | null = null;
    const created = await prisma.$transaction(async (tx) => {
      const e = await tx.expense.create({
        data: {
          ...body,
          expenseDate: toDate(body.expenseDate),
          organizationId: orgId,
          submitterId: memberId,
          sourceChannel: 'APP',
          sourceMessageId,
          status,
          submittedAt: submit ? new Date() : null,
        },
        include,
      });
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'expense.created',
        entityType: 'Expense',
        entityId: e.id,
        after: snapshot(e),
        ip: clientIp(req),
      });
      if (submit) {
        await audit(tx, {
          orgId,
          actorId: req.ctx.memberId,
          action: 'expense.submitted',
          entityType: 'Expense',
          entityId: e.id,
          before: { status: 'DRAFT' },
          after: { status },
          ip: clientIp(req),
        });
        await replaceViolations(tx, orgId, e.id, evaluation!);
        plan = await applyRouting(tx, { orgId, expenseId: e.id, submitterId: req.ctx.memberId!, evaluation: evaluation!, actorId: req.ctx.memberId ?? null, ip: clientIp(req) });
        return tx.expense.findUniqueOrThrow({ where: { id: e.id }, include });
      }
      return e;
    }).catch(async (error: unknown) => {
      if (sourceMessageId && typeof error === 'object' && error && 'code' in error && error.code === 'P2002') {
        const replay = await findReplay();
        if (replay) return { replay };
      }
      throw error;
    });
    if ('replay' in created) {
      res.status(200).json(view(created.replay));
      return;
    }
    if (plan) void notifyRouted(orgId, created.id, plan, evaluation!.needsReview);
    res.status(201).json(view(created));
  }),
);

// ── Create NEEDS_CONFIRMATION expense from a receipt extraction ─────────────
// Stores the AI-extracted values separately from what the employee enters or later corrects (for accuracy measurement).
// Manager receipts automatically submit when all submission checks pass.
expenses.post(
  '/corp/expenses/from-receipt',
  requireOrg,
  wrap(async (req, res) => {
    const body = parse<ReturnType<typeof CreateExpenseFromReceiptSchema.parse>>(CreateExpenseFromReceiptSchema, req.body);
    res.status(201).json(view(await createFromReceipt(actorOf(req), body)));
  }),
);

// ── Details with timeline ───────────────────────────────────────────────────
expenses.get(
  '/corp/expenses/:id',
  requireOrg,
  wrap(async (req, res) => {
    const e = await loadVisible(req, req.params.id);
    const events = await prisma.auditLog.findMany({
      where: { organizationId: req.ctx.orgId, entityType: 'Expense', entityId: e.id },
      orderBy: { createdAt: 'asc' },
    });
    const actorIds = [...new Set(events.map((x) => x.actorId).filter((x): x is string => !!x))];
    const actors = await prisma.orgMember.findMany({
      where: { id: { in: actorIds }, organizationId: req.ctx.orgId },
      include: { user: { select: { name: true } } },
    });
    const nameOf = new Map(actors.map((a) => [a.id, a.user.name]));

    // Submitted expenses show the check as it was made then (with the rule versions). Drafts show a live preview.
    let policyCheck: {
      preview: boolean;
      blocked: boolean;
      violations: (ReturnType<typeof publicViolation> & {
        id?: string;
        waivedAt?: Date | null;
        waiverReason?: string | null;
      })[];
    };
    if (e.status === 'DRAFT' || e.status === 'NEEDS_CONFIRMATION') {
      const ev = await checkExpense(
        prisma,
        req.ctx.orgId!,
        { amountMinor: e.amountMinor, expenseDate: dayString(e.expenseDate), merchant: e.merchant, supplierGstin: e.supplierGstin, glAccountId: e.glAccountId },
        { submitterId: e.submitterId, excludeExpenseId: e.id },
      );
      policyCheck = { preview: true, blocked: ev.blocked, violations: ev.violations.map(publicViolation) };
    } else {
      const rows = await prisma.policyViolation.findMany({
        where: { organizationId: req.ctx.orgId, expenseId: e.id },
        orderBy: { createdAt: 'asc' },
      });
      policyCheck = {
        preview: false,
        blocked: false,
        violations: rows.map((row) => ({
          ...publicViolation(row), id: row.id, waivedAt: row.waivedAt, waiverReason: row.waiverReason,
        })),
      };
    }
    // Approval state: the decisions made, who it is waiting for, and whether the viewer may decide it.
    const decisions = await prisma.approval.findMany({
      where: { organizationId: req.ctx.orgId, expenseId: e.id },
      orderBy: { decidedAt: 'asc' },
    });
    const approverIds = [...new Set([...decisions.map((d) => d.approverId), e.approverId].filter((x): x is string => !!x))];
    const approvers = await prisma.orgMember.findMany({
      where: { id: { in: approverIds }, organizationId: req.ctx.orgId },
      include: { user: { select: { name: true } } },
    });
    const approverName = new Map(approvers.map((a) => [a.id, a.user.name]));
    const stage = approvalStage(e.status, e.submitter.role);
    const decide = canDecide({
      actor: { id: req.ctx.memberId!, role: req.ctx.role! },
      submitterId: e.submitterId,
      stage,
      approverId: e.approverId,
    });
    const waiting = stage !== null;
    let noEligibleApprover = false;
    const assigned = approvers.find((member) => member.id === e.approverId);
    const validAssignment = assigned?.active && assigned.role === (stage === 'PENDING_MANAGER_APPROVAL' ? 'MANAGER' : 'FINANCE_ADMIN');
    if (stage === 'PENDING_MANAGER_APPROVAL') noEligibleApprover = !validAssignment;
    if (stage === 'PENDING_FINANCE_APPROVAL' && !validAssignment) {
      const others = await prisma.orgMember.count({
        where: { organizationId: req.ctx.orgId, role: 'FINANCE_ADMIN', active: true, id: { not: e.submitterId } },
      });
      noEligibleApprover = !!e.approverId || others === 0;
    }
    // Possible double claims: shown to the employee, the approver and finance. Colleagues' claims are only counted.
    const linkedReceipt = await prisma.receipt.findFirst({ where: { organizationId: req.ctx.orgId, expenseId: e.id }, select: { sha256: true } });
    const dupMatches = await findDuplicates({
      orgId: req.ctx.orgId!,
      expenseId: e.id,
      submitterId: e.submitterId,
      receiptSha256: linkedReceipt?.sha256,
      supplierGstin: e.supplierGstin,
      invoiceNumber: e.invoiceNumber,
      merchant: e.merchant,
      amountMinor: e.amountMinor,
      expenseDate: dayString(e.expenseDate),
    });
    const dups = shapeForViewer(dupMatches, await visibleMemberIds(req.ctx));
    res.json({
      ...view(e),
      reference: expenseRef(e.id),
      duplicates: {
        hiddenCount: dups.hiddenCount,
        items: dups.items.map(({ reason, expenseId, merchant, amountMinor, expenseDate, status, sameSubmitter }) => ({ reason, expenseId, merchant, amountMinor, expenseDate, status, sameSubmitter })),
      },
      canDecide: waiting && decide.ok,
      approvalStage: stage,
      canWaiveViolations: waiting && !policyCheck.preview && decide.ok,
      waitingFor: waiting ? (validAssignment ? assigned?.user.name : stage === 'PENDING_MANAGER_APPROVAL' ? 'A manager assignment' : 'The finance team') : null,
      noEligibleApprover,
      canRetryManagerReceipt: canRetryManagerReceipt(actorOf(req), e),
      approvals: decisions.map((d) => ({
        decision: d.decision,
        tier: d.tier,
        comment: d.comment,
        decidedAt: d.decidedAt,
        decidedBy: d.approverId ? (approverName.get(d.approverId) ?? 'Unknown') : 'Automatic approval',
      })),
      policyCheck,
      timeline: events.map((x) => ({
        at: x.createdAt,
        action: x.action,
        actor: x.actorId ? (nameOf.get(x.actorId) ?? 'Unknown') : 'System',
        before: x.before,
        after: x.after,
      })),
    });
  }),
);

// ── Edit (owner only) ───────────────────────────────────────────────────────
expenses.patch(
  '/corp/expenses/:id',
  requireOrg,
  wrap(async (req, res) => {
    const body = parse<Record<string, unknown>>(UpdateExpenseInputSchema, req.body);
    const current = await loadVisible(req, req.params.id);
    assertOwner(req, current);
    res.json(view(await editExpense(actorOf(req), current, body)));
  }),
);

// ── Status changes (owner only) ─────────────────────────────────────────────
async function withdraw(req: Request, id: string) {
  const orgId = req.ctx.orgId!;
  const current = await loadVisible(req, id);
  assertOwner(req, current);
  if (!canTransition(current.status, 'WITHDRAWN')) {
    throw new HttpError(409, `An expense that is ${current.status.toLowerCase().replace(/_/g, ' ')} cannot be withdrawn`);
  }
  return prisma.$transaction(async (tx) => {
    const r = await tx.expense.updateMany({
      where: { id, organizationId: orgId, status: current.status },
      data: { status: 'WITHDRAWN' },
    });
    if (!r.count) throw new HttpError(409, 'This expense changed. Reload and try again.');
    await audit(tx, {
      orgId,
      actorId: req.ctx.memberId,
      action: 'expense.withdrawn',
      entityType: 'Expense',
      entityId: id,
      before: { status: current.status },
      after: { status: 'WITHDRAWN' },
      ip: clientIp(req),
    });
    return tx.expense.findUniqueOrThrow({ where: { id }, include });
  });
}

// Submission evaluates policies and applies approval routing.
expenses.post(
  '/corp/expenses/:id/submit',
  requireOrg,
  wrap(async (req, res) => {
    const current = await loadVisible(req, req.params.id);
    assertOwner(req, current);
    res.json(view(await submitExpense(actorOf(req), current)));
  }),
);

expenses.post(
  '/corp/expenses/:id/recheck-approval',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const actor = actorOf(req);
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.expense.findFirst({
        where: { id: req.params.id, organizationId: actor.orgId, submitterId: actor.memberId },
        include,
      });
      if (!current) throw new HttpError(404, 'Expense not found');
      if (approvalStage(current.status, current.submitter.role) !== 'PENDING_FINANCE_APPROVAL' || current.approverId) {
        throw new HttpError(409, 'Only pending expenses without an assigned reviewer can be rechecked.');
      }
      const recordedReview = await tx.policyViolation.findFirst({
        where: {
          organizationId: actor.orgId, expenseId: current.id, waivedAt: null,
          severity: { in: ['REQUIRE_REVIEW', 'BLOCK'] },
        },
        select: { id: true },
      });
      if (recordedReview) throw new HttpError(409, 'A recorded policy violation requires an eligible reviewer.');
      const evaluation = await checkExpense(tx, actor.orgId, {
        amountMinor: current.amountMinor,
        expenseDate: dayString(current.expenseDate),
        merchant: current.merchant,
        supplierGstin: current.supplierGstin,
        glAccountId: current.glAccountId,
      }, { submitterId: actor.memberId, excludeExpenseId: current.id });
      assertNotBlocked(evaluation);
      const plan = await applyRouting(tx, {
        orgId: actor.orgId, expenseId: current.id, submitterId: actor.memberId,
        evaluation, actorId: actor.memberId, ip: actor.ip, recheckUnassigned: true,
      });
      const expense = await tx.expense.findUniqueOrThrow({ where: { id: current.id }, include });
      return { expense, plan };
    }, { isolationLevel: 'Serializable' });
    void notifyRouted(actor.orgId, result.expense.id, result.plan, false);
    res.json(view(result.expense));
  }),
);

expenses.post(
  '/corp/expenses/:id/withdraw',
  requireOrg,
  wrap(async (req, res) => {
    res.json(view(await withdraw(req, req.params.id)));
  }),
);

// Only an unsubmitted draft can be deleted; anything submitted is withdrawn instead, so the history stays.
expenses.delete(
  '/corp/expenses/:id',
  requireOrg,
  wrap(async (req, res) => {
    const current = await loadVisible(req, req.params.id);
    assertOwner(req, current);
    await discardExpense(actorOf(req), current);
    res.status(204).end();
  }),
);
