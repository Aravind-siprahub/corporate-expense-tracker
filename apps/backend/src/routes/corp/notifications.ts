import { Router } from 'express';
import prisma from '@repo/db';
import { HttpError, requireOrg, wrap } from '../../lib';

export const notifications = Router();

notifications.get('/corp/notifications', requireOrg, wrap(async (req, res) => {
  const page = Number(req.query.page ?? 1);
  const limit = Number(req.query.limit ?? 25);
  if (!Number.isInteger(page) || page < 1 || page > 100_000 ||
      !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new HttpError(400, 'Invalid notification pagination');
  }
  const where = { organizationId: req.ctx.orgId!, memberId: req.ctx.memberId! };
  const [rows, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit + 1,
      select: { id: true, type: true, title: true, body: true, expenseId: true, readAt: true, createdAt: true },
    }),
    prisma.notification.count({ where: { ...where, readAt: null } }),
  ]);
  res.json({ items: rows.slice(0, limit), unreadCount, hasMore: rows.length > limit });
}));

notifications.post('/corp/notifications/:id/read', requireOrg, wrap(async (req, res) => {
  const where = { id: req.params.id, organizationId: req.ctx.orgId!, memberId: req.ctx.memberId! };
  const updated = await prisma.notification.updateMany({ where: { ...where, readAt: null }, data: { readAt: new Date() } });
  if (!updated.count && !(await prisma.notification.findFirst({ where, select: { id: true } }))) {
    throw new HttpError(404, 'Notification not found');
  }
  res.json({ ok: true });
}));

notifications.post('/corp/notifications/read-all', requireOrg, wrap(async (req, res) => {
  await prisma.notification.updateMany({
    where: { organizationId: req.ctx.orgId!, memberId: req.ctx.memberId!, readAt: null },
    data: { readAt: new Date() },
  });
  res.json({ ok: true });
}));
