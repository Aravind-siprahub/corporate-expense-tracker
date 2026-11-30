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
}) => ({
  id: o.id,
  name: o.name,
  legalName: o.legalName,
  gstin: o.gstin,
  defaultCurrency: o.defaultCurrency,
  timezone: o.timezone,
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
    const body = parse<{ name?: string; legalName?: string | null; gstin?: string | null; timezone?: string }>(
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
