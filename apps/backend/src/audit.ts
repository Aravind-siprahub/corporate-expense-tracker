import type { Request } from 'express';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';

type Db = Pick<typeof prisma, 'auditLog'> | Prisma.TransactionClient;

export interface AuditEntry {
  orgId: string;
  actorId?: string | null;
  action: string; // e.g. "employee.role_changed"
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
}

/**
 * Record an audit entry. Pass the transaction client so the entry commits or rolls back together with the change.
 * Never put secrets, codes or receipt contents in before/after.
 */
export async function audit(db: Db, e: AuditEntry) {
  await db.auditLog.create({
    data: {
      organizationId: e.orgId,
      actorId: e.actorId ?? null,
      action: e.action,
      entityType: e.entityType,
      entityId: e.entityId,
      before: (e.before ?? undefined) as Prisma.InputJsonValue | undefined,
      after: (e.after ?? undefined) as Prisma.InputJsonValue | undefined,
      ip: e.ip ?? null,
    },
  });
}

export const clientIp = (req: Request) => req.ip ?? null;
