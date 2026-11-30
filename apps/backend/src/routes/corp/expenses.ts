import { Router, type Request } from 'express';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import {
  CreateExpenseInputSchema,
  ExpenseListQuerySchema,
  UpdateExpenseInputSchema,
  taxProblem,
} from '@repo/validators';
import { HttpError, parse, requireOrg, wrap } from '../../lib';
import { audit, clientIp } from '../../audit';
import { visibleMemberIds } from '../../rbac';
import { assertNotBlocked, checkExpense, publicViolation, replaceViolations } from '../../policyService';
import type { Evaluation } from '../../policyEngine';
import { applyRouting, notifyRouted } from '../../approvalService';
import { canDecide, type Route } from '../../approvalRouting';
import { canEdit, canTransition, keyFieldsChanged, statusAfterEdit, type ExpenseStatus } from '../../expenseState';

export const expenses = Router();

const include = {
  submitter: { include: { user: { select: { name: true, email: true } } } },
  glAccount: { select: { id: true, code: true, name: true, active: true } },
} as const;
type Row = Prisma.ExpenseGetPayload<{ include: typeof include }>;

const dayString = (d: Date) => d.toISOString().slice(0, 10);
const toDate = (s: string) => new Date(`${s}T00:00:00.000Z`);

/** Today's date (YYYY-MM-DD) in the organisation's timezone, so "not in the future" is right around midnight IST. */
function todayIn(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(),
  );
}

/** An expense can only be coded to an active account of the caller's own organisation. */
async function assertAccountUsable(organizationId: string, glAccountId: string) {
  const a = await prisma.glAccount.findFirst({ where: { id: glAccountId, organizationId }, select: { active: true } });
  if (!a) throw new HttpError(400, 'That account was not found');
  if (!a.active) throw new HttpError(400, 'That account is no longer active');
}

async function assertNotFuture(organizationId: string, expenseDate: string) {
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { timezone: true } });
  if (expenseDate > todayIn(org.timezone)) throw new HttpError(400, 'The expense date cannot be in the future');
}

const view = (e: Row) => ({
  id: e.id,
  status: e.status,
  merchant: e.merchant,
  expenseDate: dayString(e.expenseDate),
  amountMinor: e.amountMinor,
  currency: e.currency,
  paymentMethod: e.paymentMethod,
  glAccountId: e.glAccountId,
  glAccount: e.glAccount,
  businessPurpose: e.businessPurpose,
  projectRef: e.projectRef,
  supplierGstin: e.supplierGstin,
  invoiceNumber: e.invoiceNumber,
  taxCgstMinor: e.taxCgstMinor,
  taxSgstMinor: e.taxSgstMinor,
  taxIgstMinor: e.taxIgstMinor,
  taxTotalMinor: e.taxTotalMinor,
  sourceChannel: e.sourceChannel,
  submittedAt: e.submittedAt,
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
  submitter: { id: e.submitterId, name: e.submitter.user.name, email: e.submitter.user.email },
});

const snapshot = (e: Row) => ({
  merchant: e.merchant,
  expenseDate: dayString(e.expenseDate),
  amountMinor: e.amountMinor,
  status: e.status,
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
      ...(q.status ? { status: q.status } : {}),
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
    const { submit, ...body } = parse<
      ReturnType<typeof CreateExpenseInputSchema.parse> & { submit?: boolean }
    >(CreateExpenseInputSchema, req.body);
    const orgId = req.ctx.orgId!;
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
          submitterId: req.ctx.memberId!,
          sourceChannel: 'APP',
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
    });
    if (plan) void notifyRouted(orgId, created.id, plan, evaluation!.needsReview);
    res.status(201).json(view(created));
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
    let policyCheck: { preview: boolean; blocked: boolean; violations: ReturnType<typeof publicViolation>[] };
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
      policyCheck = { preview: false, blocked: false, violations: rows.map(publicViolation) };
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
    const decide = canDecide({
      actor: { id: req.ctx.memberId!, role: req.ctx.role! },
      submitterId: e.submitterId,
      submitterManagerId: e.submitter.managerId,
      approverId: e.approverId,
    });
    const waiting = e.status === 'PENDING_APPROVAL';
    let noEligibleApprover = false;
    if (waiting && !e.approverId) {
      const others = await prisma.orgMember.count({
        where: { organizationId: req.ctx.orgId, role: 'FINANCE_ADMIN', active: true, id: { not: e.submitterId } },
      });
      noEligibleApprover = others === 0;
    }
    res.json({
      ...view(e),
      canDecide: waiting && decide.ok,
      waitingFor: waiting ? (e.approverId ? (approverName.get(e.approverId) ?? 'An approver') : 'The finance team') : null,
      noEligibleApprover,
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
    const orgId = req.ctx.orgId!;
    const current = await loadVisible(req, req.params.id);
    assertOwner(req, current);
    if (!canEdit(current.status)) throw new HttpError(409, 'This expense can no longer be edited');

    // Cross-field rules are checked on the result of the edit, not on the patch alone.
    const merged = { ...view(current), ...body } as ReturnType<typeof view> & Record<string, unknown>;
    const problem = taxProblem(merged);
    if (problem) throw new HttpError(400, problem);
    if (typeof body.expenseDate === 'string') await assertNotFuture(orgId, body.expenseDate);
    if (typeof body.glAccountId === 'string' && body.glAccountId !== current.glAccountId) {
      await assertAccountUsable(orgId, body.glAccountId);
    }

    const before = view(current) as Record<string, unknown>;
    const changed = Object.keys(body).filter((k) => JSON.stringify(body[k] ?? null) !== JSON.stringify(before[k] ?? null));
    if (changed.length === 0) return res.json(view(current));

    const nextStatus = statusAfterEdit(current.status);

    // An edit to a submitted expense is checked against the rules again; a BLOCK rule refuses the edit.
    let evaluation: Evaluation | null = null;
    if (nextStatus === 'PENDING_APPROVAL') {
      evaluation = await checkExpense(
        prisma,
        orgId,
        {
          amountMinor: merged.amountMinor as number,
          expenseDate: merged.expenseDate as string,
          merchant: merged.merchant as string,
          supplierGstin: (merged.supplierGstin as string | null) ?? null,
          glAccountId: (merged.glAccountId as string | null) ?? null,
        },
        { submitterId: current.submitterId, excludeExpenseId: current.id },
      );
      assertNotBlocked(evaluation);
    }
    const approvalReset =
      (current.status === 'PENDING_APPROVAL' && keyFieldsChanged(changed)) || current.status === 'NEEDS_CLARIFICATION';

    let resubmitPlan: Route | null = null;
    const updated = await prisma.$transaction(async (tx) => {
      // The status guard makes a concurrent withdraw or decision win over this edit.
      const r = await tx.expense.updateMany({
        where: { id: current.id, organizationId: orgId, status: current.status },
        data: {
          ...Object.fromEntries(changed.map((k) => [k, k === 'expenseDate' ? toDate(body[k] as string) : body[k]])),
          status: nextStatus,
          ...(nextStatus === 'PENDING_APPROVAL' && current.status !== 'PENDING_APPROVAL' ? { submittedAt: new Date() } : {}),
        },
      });
      if (!r.count) throw new HttpError(409, 'This expense changed while you were editing. Reload and try again.');
      const e = await tx.expense.findUniqueOrThrow({ where: { id: current.id }, include });
      if (evaluation) await replaceViolations(tx, orgId, current.id, evaluation);
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'expense.updated',
        entityType: 'Expense',
        entityId: current.id,
        before: { ...Object.fromEntries(changed.map((k) => [k, before[k]])), status: current.status },
        after: { ...Object.fromEntries(changed.map((k) => [k, body[k] ?? null])), status: e.status, approvalReset },
        ip: clientIp(req),
      });
      if (current.status === 'NEEDS_CLARIFICATION' && evaluation) {
        // Answering a clarification request sends it back to the approver (or approves it, if nothing needs a person).
        resubmitPlan = await applyRouting(tx, { orgId, expenseId: current.id, submitterId: current.submitterId, evaluation, actorId: req.ctx.memberId ?? null, ip: clientIp(req) });
        return tx.expense.findUniqueOrThrow({ where: { id: current.id }, include });
      }
      return e;
    });
    if (resubmitPlan && evaluation) void notifyRouted(orgId, current.id, resubmitPlan, evaluation.needsReview);
    res.json(view(updated));
  }),
);

// ── Status changes (owner only) ─────────────────────────────────────────────
async function transition(req: Request, id: string, to: ExpenseStatus, action: string) {
  const orgId = req.ctx.orgId!;
  const current = await loadVisible(req, id);
  assertOwner(req, current);
  if (!canTransition(current.status, to)) {
    throw new HttpError(409, `An expense that is ${current.status.toLowerCase().replace(/_/g, ' ')} cannot be ${to === 'WITHDRAWN' ? 'withdrawn' : 'submitted'}`);
  }
  // Submitting checks the company rules first; a BLOCK rule leaves the expense as it was.
  let evaluation: Evaluation | null = null;
  if (to === 'PENDING_APPROVAL') {
    evaluation = await checkExpense(
      prisma,
      orgId,
      { amountMinor: current.amountMinor, expenseDate: dayString(current.expenseDate), merchant: current.merchant, supplierGstin: current.supplierGstin, glAccountId: current.glAccountId },
      { submitterId: current.submitterId, excludeExpenseId: current.id },
    );
    assertNotBlocked(evaluation);
  }
  let plan: Route | null = null;
  const result = await prisma.$transaction(async (tx) => {
    const r = await tx.expense.updateMany({
      where: { id, organizationId: orgId, status: current.status },
      data: { status: to, ...(to === 'PENDING_APPROVAL' ? { submittedAt: new Date() } : {}) },
    });
    if (!r.count) throw new HttpError(409, 'This expense changed. Reload and try again.');
    if (evaluation) await replaceViolations(tx, orgId, id, evaluation);
    await audit(tx, {
      orgId,
      actorId: req.ctx.memberId,
      action,
      entityType: 'Expense',
      entityId: id,
      before: { status: current.status },
      after: { status: to },
      ip: clientIp(req),
    });
    if (evaluation) {
      plan = await applyRouting(tx, { orgId, expenseId: id, submitterId: current.submitterId, evaluation, actorId: req.ctx.memberId ?? null, ip: clientIp(req) });
    }
    return tx.expense.findUniqueOrThrow({ where: { id }, include });
  });
  if (plan && evaluation) void notifyRouted(orgId, id, plan, evaluation.needsReview);
  return result;
}

// Submitting always means "waiting for approval" for now: approval rules and thresholds come in later phases,
// and nothing is auto-approved.
expenses.post(
  '/corp/expenses/:id/submit',
  requireOrg,
  wrap(async (req, res) => {
    res.json(view(await transition(req, req.params.id, 'PENDING_APPROVAL', 'expense.submitted')));
  }),
);

expenses.post(
  '/corp/expenses/:id/withdraw',
  requireOrg,
  wrap(async (req, res) => {
    res.json(view(await transition(req, req.params.id, 'WITHDRAWN', 'expense.withdrawn')));
  }),
);

// Only an unsubmitted draft can be deleted; anything submitted is withdrawn instead, so the history stays.
expenses.delete(
  '/corp/expenses/:id',
  requireOrg,
  wrap(async (req, res) => {
    const orgId = req.ctx.orgId!;
    const current = await loadVisible(req, req.params.id);
    assertOwner(req, current);
    if (current.status !== 'DRAFT') throw new HttpError(409, 'Only a draft can be deleted. Withdraw submitted expenses instead.');
    await prisma.$transaction(async (tx) => {
      const r = await tx.expense.deleteMany({ where: { id: current.id, organizationId: orgId, status: 'DRAFT' } });
      if (!r.count) throw new HttpError(409, 'This expense changed. Reload and try again.');
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'expense.deleted',
        entityType: 'Expense',
        entityId: current.id,
        before: snapshot(current),
        ip: clientIp(req),
      });
    });
    res.status(204).end();
  }),
);
