import { Router } from 'express';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import { AuditListQuerySchema } from '@repo/validators';
import { parse, requireOrg, requireRole, wrap } from '../../lib';
import { toDate } from '../../expenseService';

export const auditRoutes = Router();

function nextDayUtc(day: string): Date {
  const d = toDate(day);
  return new Date(d.getTime() + 86_400_000);
}

// ── Read-only paginated audit trail (Finance Admin only; no write endpoints exist) ──
auditRoutes.get(
  '/corp/audit',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const orgId = req.ctx.orgId!;
    const q = parse<{
      actorId?: string;
      entityType?: string;
      action?: string;
      from?: string;
      to?: string;
      page: number;
      limit: number;
    }>(AuditListQuerySchema, req.query);

    const where: Prisma.AuditLogWhereInput = {
      organizationId: orgId,
      ...(q.actorId ? { actorId: q.actorId } : {}),
      ...(q.entityType ? { entityType: { equals: q.entityType, mode: 'insensitive' } } : {}),
      ...(q.action ? { action: { contains: q.action, mode: 'insensitive' } } : {}),
      ...(q.from || q.to
        ? {
            createdAt: {
              ...(q.from ? { gte: toDate(q.from) } : {}),
              ...(q.to ? { lt: nextDayUtc(q.to) } : {}),
            },
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { seq: 'desc' },
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
    ]);

    const actorIds = [...new Set(rows.map((r) => r.actorId).filter((x): x is string => Boolean(x)))];
    const members = actorIds.length
      ? await prisma.orgMember.findMany({
          where: { id: { in: actorIds }, organizationId: orgId },
          select: { id: true, user: { select: { name: true, email: true } } },
        })
      : [];
    const actorMap = new Map(members.map((m) => [m.id, { id: m.id, name: m.user.name, email: m.user.email }]));

    res.json({
      items: rows.map((r) => ({
        id: r.id,
        seq: r.seq,
        createdAt: r.createdAt,
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        actor: r.actorId ? (actorMap.get(r.actorId) ?? { id: r.actorId, name: 'Former member', email: '' }) : null,
        ip: r.ip,
        before: r.before,
        after: r.after,
        hashed: Boolean(r.hash),
      })),
      page: q.page,
      limit: q.limit,
      total,
    });
  }),
);
