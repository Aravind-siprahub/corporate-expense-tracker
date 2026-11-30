import { Router } from 'express';
import prisma, { Prisma } from '@repo/db';
import { requireOrg, requireRole, wrap } from '../../lib';
import { summariseCorrections, type Corrections } from '../../aiCorrections';

export const aiStats = Router();

// How accurate the AI reading has been, from what employees confirmed or corrected. Finance admins only.
// This is the evidence for the POC acceptance criteria (for example "amount correct on first read").
aiStats.get(
  '/corp/ai/accuracy',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const rows = await prisma.expense.findMany({
      where: { organizationId: req.ctx.orgId, aiCorrections: { not: Prisma.DbNull } },
      select: { aiCorrections: true },
      take: 5000,
    });
    const all = rows.map((r) => r.aiCorrections as unknown as Corrections | null).filter((c): c is Corrections => !!c && Array.isArray(c.compared));
    res.json(summariseCorrections(all));
  }),
);
