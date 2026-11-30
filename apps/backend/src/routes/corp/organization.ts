import { Router } from 'express';
import prisma from '@repo/db';
import { UpdateOrganizationSchema } from '@repo/validators';
import { HttpError, parse, requireOrg, requireRole, wrap } from '../../lib';
import { audit, clientIp } from '../../audit';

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
