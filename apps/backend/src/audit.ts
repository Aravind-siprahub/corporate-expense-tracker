import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import { computeAuditHash } from './auditChain';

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

const clean = (v: unknown) => (v === undefined || v === null ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue));

/**
 * Record an audit entry. Pass the transaction client so the entry commits or rolls back together with the change.
 * Never put secrets, codes or receipt contents in before/after.
 *
 * Each entry also stores a hash that links it to the previous entry of the same organisation (see auditChain.ts), so
 * later changes to the history can be detected. Entries of one organisation are written one at a time to keep the chain
 * in order.
 */
export async function audit(db: Db, e: AuditEntry) {
  // Called outside a transaction: open one, because the chain needs its lock held until the entry is written.
  if ('$transaction' in db) {
    await (db as typeof prisma).$transaction((tx) => writeEntry(tx, e));
    return;
  }
  await writeEntry(db as Prisma.TransactionClient, e);
}

async function writeEntry(tx: Prisma.TransactionClient, e: AuditEntry) {
  const id = randomUUID();
  const createdAt = new Date();
  const before = clean(e.before);
  const after = clean(e.after);
  // Wait for any other entry of this organisation that is being written, then read the last hash (a separate statement,
  // so it sees whatever that other entry just committed).
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${e.orgId}))`;
  const last = await tx.auditLog.findFirst({
    where: { organizationId: e.orgId, hash: { not: null } },
    orderBy: { seq: 'desc' },
    select: { hash: true },
  });
  const prevHash = last?.hash ?? null;
  const hash = computeAuditHash(prevHash, {
    id,
    organizationId: e.orgId,
    actorId: e.actorId ?? null,
    action: e.action,
    entityType: e.entityType,
    entityId: e.entityId,
    before,
    after,
    ip: e.ip ?? null,
    createdAt,
  });
  await tx.auditLog.create({
    data: {
      id,
      organizationId: e.orgId,
      actorId: e.actorId ?? null,
      action: e.action,
      entityType: e.entityType,
      entityId: e.entityId,
      before,
      after,
      ip: e.ip ?? null,
      createdAt,
      prevHash,
      hash,
    },
  });
}

export const clientIp = (req: Request) => req.ip ?? null;
