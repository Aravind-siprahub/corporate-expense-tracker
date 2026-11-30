import { Router } from 'express';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import {
  CreatePolicySchema,
  PreviewPolicySchema,
  UpdatePolicySchema,
  checkPolicyParams,
  type PolicySeverity,
  type PolicyType,
} from '@repo/validators';
import { HttpError, parse, requireOrg, requireRole, wrap } from '../../lib';
import { audit, clientIp } from '../../audit';
import { checkExpense, publicViolation } from '../../policyService';

export const policies = Router();

const include = { glAccount: { select: { code: true, name: true } } } as const;
type Row = Prisma.PolicyGetPayload<{ include: typeof include }>;

const view = (p: Row) => ({
  id: p.id,
  name: p.name,
  type: p.type,
  params: p.params,
  severity: p.severity,
  glAccountId: p.glAccountId,
  glAccount: p.glAccount,
  active: p.active,
  version: p.version,
});
const snapshot = (p: { name: string; params: unknown; severity: string; glAccountId: string | null; active: boolean; version: number }) => ({
  name: p.name,
  params: p.params,
  severity: p.severity,
  glAccountId: p.glAccountId,
  active: p.active,
  version: p.version,
});

async function assertAccount(organizationId: string, glAccountId: string) {
  const a = await prisma.glAccount.findFirst({ where: { id: glAccountId, organizationId } });
  if (!a) throw new HttpError(400, 'That account was not found');
}

// Managers can read the rules (to understand why something was flagged); only finance admins change them.
policies.get(
  '/corp/policies',
  requireOrg,
  requireRole('MANAGER', 'FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const rows = await prisma.policy.findMany({
      where: { organizationId: req.ctx.orgId },
      include,
      orderBy: [{ active: 'desc' }, { createdAt: 'asc' }],
    });
    res.json(rows.map(view));
  }),
);

policies.post(
  '/corp/policies',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const body = parse<{
      name: string;
      type: PolicyType;
      params: Record<string, unknown>;
      severity?: PolicySeverity;
      glAccountId?: string | null;
      active?: boolean;
    }>(CreatePolicySchema, req.body);
    const orgId = req.ctx.orgId!;
    if (body.glAccountId) await assertAccount(orgId, body.glAccountId);
    const params = checkPolicyParams(body.type, body.params);
    if (!params.ok) throw new HttpError(400, params.message);
    // An approval threshold means "a manager must approve above this amount", so its severity is fixed.
    const severity: PolicySeverity = body.type === 'APPROVAL_THRESHOLD' ? 'REQUIRE_REVIEW' : (body.severity ?? 'WARN');

    const created = await prisma.$transaction(async (tx) => {
      const p = await tx.policy.create({
        data: {
          organizationId: orgId,
          name: body.name,
          type: body.type,
          params: params.params,
          severity,
          glAccountId: body.glAccountId ?? null,
          active: body.active ?? true,
        },
        include,
      });
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'policy.created',
        entityType: 'Policy',
        entityId: p.id,
        after: { type: p.type, ...snapshot(p) },
        ip: clientIp(req),
      });
      return p;
    });
    res.status(201).json(view(created));
  }),
);

policies.patch(
  '/corp/policies/:id',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const body = parse<{
      name?: string;
      params?: Record<string, unknown>;
      severity?: PolicySeverity;
      glAccountId?: string | null;
      active?: boolean;
    }>(UpdatePolicySchema, req.body);
    const orgId = req.ctx.orgId!;
    const updated = await prisma.$transaction(async (tx) => {
      const before = await tx.policy.findFirst({ where: { id: req.params.id, organizationId: orgId }, include });
      if (!before) throw new HttpError(404, 'Policy not found');
      const data: Prisma.PolicyUncheckedUpdateInput = {};
      if (body.name !== undefined) data.name = body.name;
      if (body.params !== undefined) {
        const c = checkPolicyParams(before.type, body.params);
        if (!c.ok) throw new HttpError(400, c.message);
        data.params = c.params;
      }
      if (body.severity !== undefined && before.type !== 'APPROVAL_THRESHOLD') data.severity = body.severity;
      if (body.glAccountId !== undefined) {
        if (body.glAccountId) await assertAccount(orgId, body.glAccountId);
        data.glAccountId = body.glAccountId;
      }
      if (body.active !== undefined) data.active = body.active;

      const changed =
        (data.name !== undefined && data.name !== before.name) ||
        (data.params !== undefined && JSON.stringify(data.params) !== JSON.stringify(before.params)) ||
        (data.severity !== undefined && data.severity !== before.severity) ||
        (data.glAccountId !== undefined && data.glAccountId !== before.glAccountId) ||
        (data.active !== undefined && data.active !== before.active);
      if (!changed) return before;

      // Every real change makes a new version, so an old expense can say which version it was checked against.
      const after = await tx.policy.update({ where: { id: before.id }, data: { ...data, version: { increment: 1 } }, include });
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'policy.updated',
        entityType: 'Policy',
        entityId: before.id,
        before: snapshot(before),
        after: snapshot(after),
        ip: clientIp(req),
      });
      return after;
    });
    res.json(view(updated));
  }),
);

// A rule that has been applied to an expense stays in the record: switch it off instead of deleting it.
policies.delete(
  '/corp/policies/:id',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const orgId = req.ctx.orgId!;
    await prisma.$transaction(async (tx) => {
      const p = await tx.policy.findFirst({ where: { id: req.params.id, organizationId: orgId } });
      if (!p) throw new HttpError(404, 'Policy not found');
      if ((await tx.policyViolation.count({ where: { policyId: p.id } })) > 0) {
        throw new HttpError(409, 'This rule has been applied to expenses, so it cannot be deleted. Switch it off instead.');
      }
      await tx.policy.delete({ where: { id: p.id } });
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'policy.deleted',
        entityType: 'Policy',
        entityId: p.id,
        before: { type: p.type, name: p.name, params: p.params },
        ip: clientIp(req),
      });
    });
    res.status(204).end();
  }),
);

// "Test a rule": runs the saved rules (or just one) against a sample expense. Nothing is saved.
policies.post(
  '/corp/policies/preview',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const b = parse<{
      amountMinor: number;
      expenseDate: string;
      merchant?: string;
      glAccountId?: string | null;
      supplierGstin?: string | null;
      receiptCount?: number;
      submitterId?: string;
      ruleId?: string;
    }>(PreviewPolicySchema, req.body);
    const orgId = req.ctx.orgId!;
    if (b.glAccountId) await assertAccount(orgId, b.glAccountId);
    if (b.submitterId && !(await prisma.orgMember.findFirst({ where: { id: b.submitterId, organizationId: orgId } }))) {
      throw new HttpError(400, 'That person was not found');
    }
    if (b.ruleId && !(await prisma.policy.findFirst({ where: { id: b.ruleId, organizationId: orgId } }))) {
      throw new HttpError(404, 'Policy not found');
    }
    const ev = await checkExpense(
      prisma,
      orgId,
      {
        amountMinor: b.amountMinor,
        expenseDate: b.expenseDate,
        merchant: b.merchant ?? 'Sample merchant',
        supplierGstin: b.supplierGstin ?? null,
        glAccountId: b.glAccountId ?? null,
      },
      { submitterId: b.submitterId ?? null, receiptCount: b.receiptCount ?? 0, onlyRuleId: b.ruleId },
    );
    res.json({
      violations: ev.violations.map(publicViolation),
      thresholds: ev.thresholds,
      blocked: ev.blocked,
      needsReview: ev.needsReview,
    });
  }),
);
