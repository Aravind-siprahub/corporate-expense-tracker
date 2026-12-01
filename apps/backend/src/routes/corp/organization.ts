import { Router } from 'express';
import prisma from '@repo/db';
import { UpdateOrganizationSchema, UpdateRetentionSchema } from '@repo/validators';
import { HttpError, parse, requireOrg, requireRole, wrap } from '../../lib';
import { audit, clientIp } from '../../audit';
import { verifyAuditChain } from '../../auditService';

export const organization = Router();

const view = (o: {
  id: string;
  name: string;
  legalName: string | null;
  gstin: string | null;
  defaultCurrency: string;
  timezone: string;
  autoApproveEnabled: boolean;
}) => ({
  id: o.id,
  name: o.name,
  legalName: o.legalName,
  gstin: o.gstin,
  defaultCurrency: o.defaultCurrency,
  timezone: o.timezone,
  autoApproveEnabled: o.autoApproveEnabled,
});

organization.get(
  '/corp/organization',
  requireOrg,
  wrap(async (req, res) => {
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: req.ctx.orgId } });
    res.json(view(org));
  }),
);

organization.patch(
  '/corp/organization',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const body = parse<{ name?: string; legalName?: string | null; gstin?: string | null; timezone?: string; autoApproveEnabled?: boolean }>(
      UpdateOrganizationSchema,
      req.body,
    );
    if (body.timezone) {
      try {
        new Intl.DateTimeFormat('en-IN', { timeZone: body.timezone });
      } catch {
        throw new HttpError(400, 'Unknown timezone');
      }
    }
    const orgId = req.ctx.orgId!;
    if (body.autoApproveEnabled === true) {
      // Without a threshold, "below every threshold" means nothing, so automatic approval needs at least one.
      const thresholds = await prisma.policy.count({ where: { organizationId: orgId, type: 'APPROVAL_THRESHOLD', active: true } });
      if (thresholds === 0) {
        throw new HttpError(400, 'Set an approval threshold in Policies first. Automatic approval only applies below it.');
      }
    }
    const updated = await prisma.$transaction(async (tx) => {
      const before = await tx.organization.findUniqueOrThrow({ where: { id: orgId } });
      const after = await tx.organization.update({ where: { id: orgId }, data: body });
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'organization.updated',
        entityType: 'Organization',
        entityId: orgId,
        before: view(before),
        after: view(after),
        ip: clientIp(req),
      });
      return after;
    });
    res.json(view(updated));
  }),
);

// ── Retention: how long receipt files and chat contents are kept (finance admin). Empty = keep. ──
const retentionView = (o: { receiptRetentionDays: number | null; chatRetentionDays: number | null }) => ({
  receiptRetentionDays: o.receiptRetentionDays,
  chatRetentionDays: o.chatRetentionDays,
  minDays: 30,
  maxDays: 3650,
});

organization.get(
  '/corp/organization/retention',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: req.ctx.orgId }, select: { receiptRetentionDays: true, chatRetentionDays: true } });
    res.json(retentionView(org));
  }),
);

organization.patch(
  '/corp/organization/retention',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const body = parse<{ receiptRetentionDays?: number | null; chatRetentionDays?: number | null }>(UpdateRetentionSchema, req.body);
    const orgId = req.ctx.orgId!;
    const updated = await prisma.$transaction(async (tx) => {
      const before = await tx.organization.findUniqueOrThrow({ where: { id: orgId }, select: { receiptRetentionDays: true, chatRetentionDays: true } });
      const after = await tx.organization.update({ where: { id: orgId }, data: body, select: { receiptRetentionDays: true, chatRetentionDays: true } });
      await audit(tx, { orgId, actorId: req.ctx.memberId, action: 'organization.retention_changed', entityType: 'Organization', entityId: orgId, before, after, ip: clientIp(req) });
      return after;
    });
    res.json(retentionView(updated));
  }),
);

// ── Audit log check: has the history been altered? (finance admin) ──
organization.get(
  '/corp/audit/verify',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const r = await verifyAuditChain(req.ctx.orgId!);
    res.json({ ok: r.ok, entriesChecked: r.checked, entriesBeforeChainStarted: r.unchained, problems: r.problems });
  }),
);
