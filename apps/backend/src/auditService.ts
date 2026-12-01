// Reads an organisation's audit log in order and checks the hash chain (see auditChain.ts).
import prisma from '@repo/db';
import { verifyRows, type ChainFields } from './auditChain';

export async function verifyAuditChain(orgId: string) {
  const PAGE = 1000;
  let afterSeq = 0;
  const rows: (ChainFields & { prevHash: string | null; hash: string | null })[] = [];
  for (;;) {
    const page = await prisma.auditLog.findMany({ where: { organizationId: orgId, seq: { gt: afterSeq } }, orderBy: { seq: 'asc' }, take: PAGE });
    for (const r of page) {
      rows.push({
        id: r.id,
        organizationId: r.organizationId,
        actorId: r.actorId,
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        before: r.before,
        after: r.after,
        ip: r.ip,
        createdAt: r.createdAt,
        prevHash: r.prevHash,
        hash: r.hash,
      });
    }
    if (page.length < PAGE) break;
    afterSeq = page[page.length - 1].seq;
  }
  return verifyRows(rows);
}
