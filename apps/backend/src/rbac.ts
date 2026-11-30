import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import { HttpError, type Ctx } from './lib';

type Db = Pick<typeof prisma, 'orgMember'> | Prisma.TransactionClient;

/**
 * Which people's records the caller may see.
 *  - FINANCE_ADMIN: everyone in the organisation (returns null = no restriction beyond the organisation)
 *  - MANAGER: themselves and their direct reports
 *  - EMPLOYEE: only themselves
 */
export async function visibleMemberIds(ctx: Ctx, db: Db = prisma): Promise<string[] | null> {
  if (ctx.role === 'FINANCE_ADMIN') return null;
  if (ctx.role === 'MANAGER') {
    const reports = await db.orgMember.findMany({
      where: { organizationId: ctx.orgId, managerId: ctx.memberId, active: true },
      select: { id: true },
    });
    return [ctx.memberId!, ...reports.map((r) => r.id)];
  }
  return [ctx.memberId!];
}

/** True if making `managerId` the manager of `memberId` would create a loop (A manages B manages A). */
export async function wouldCreateCycle(
  organizationId: string,
  memberId: string,
  managerId: string,
  db: Db = prisma,
): Promise<boolean> {
  let current: string | null = managerId;
  for (let hops = 0; current && hops < 1000; hops++) {
    if (current === memberId) return true;
    const row: { managerId: string | null } | null = await db.orgMember.findFirst({
      where: { id: current, organizationId },
      select: { managerId: true },
    });
    current = row?.managerId ?? null;
  }
  return false;
}

/** A manager must exist in the same organisation, be active, differ from the person, and not create a loop. */
export async function assertValidManager(
  organizationId: string,
  managerId: string,
  memberId: string | null,
  db: Db = prisma,
) {
  const m = await db.orgMember.findFirst({ where: { id: managerId, organizationId, active: true } });
  if (!m) throw new HttpError(400, 'That manager was not found in your organisation');
  if (memberId) {
    if (managerId === memberId) throw new HttpError(400, 'A person cannot be their own manager');
    if (await wouldCreateCycle(organizationId, memberId, managerId, db)) {
      throw new HttpError(400, 'That would create a reporting loop');
    }
  }
  return m;
}

/** Throws 409 if this change would leave the organisation without an active finance admin. */
export async function assertNotLastFinanceAdmin(organizationId: string, memberId: string, db: Db = prisma) {
  const others = await db.orgMember.count({
    where: { organizationId, role: 'FINANCE_ADMIN', active: true, id: { not: memberId } },
  });
  if (others === 0) throw new HttpError(409, 'The organisation must keep at least one active finance admin');
}
