// Retention: how long the company keeps receipt files and chat message contents.
//
// The company chooses the numbers (Organization.receiptRetentionDays / chatRetentionDays). Nothing is assumed: when a
// setting is empty, nothing is ever removed. What is removed, and what is not:
//  - Receipt FILES are deleted once they are older than the setting AND their expense is finished (approved, rejected
//    or withdrawn), or they were never attached to an expense. The receipt's record (who, when, size, hash) stays.
//  - Chat messages lose their text and attachment reference. The record that a message arrived stays.
//  - The audit log is never touched; it is append-only.
import prisma, { Prisma } from '@repo/db';
import { audit } from './audit';
import { storage } from './storage';

export const MIN_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 3650;
const FINISHED = ['APPROVED', 'REJECTED', 'WITHDRAWN'] as const;
const FINISHED_MESSAGE = ['DONE', 'FAILED', 'IGNORED'] as const;

export interface RetentionSummary {
  organizations: number;
  receiptFilesRemoved: number;
  receiptFilesFailed: number;
  chatMessagesCleared: number;
}

export async function runRetention(opts: { now?: Date; dryRun?: boolean } = {}): Promise<RetentionSummary> {
  const now = opts.now ?? new Date();
  const days = (n: number) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000);
  const orgs = await prisma.organization.findMany({
    where: { OR: [{ receiptRetentionDays: { not: null } }, { chatRetentionDays: { not: null } }] },
    select: { id: true, receiptRetentionDays: true, chatRetentionDays: true },
  });
  const out: RetentionSummary = { organizations: orgs.length, receiptFilesRemoved: 0, receiptFilesFailed: 0, chatMessagesCleared: 0 };

  for (const org of orgs) {
    if (org.receiptRetentionDays != null) {
      const old = await prisma.receipt.findMany({
        where: {
          organizationId: org.id,
          fileDeletedAt: null,
          createdAt: { lt: days(org.receiptRetentionDays) },
          OR: [{ expenseId: null }, { expense: { status: { in: [...FINISHED] } } }],
        },
        select: { id: true, storageKey: true, createdAt: true },
        take: 500,
      });
      for (const r of old) {
        if (opts.dryRun) {
          out.receiptFilesRemoved++;
          continue;
        }
        try {
          await storage.delete(r.storageKey);
          await prisma.$transaction(async (tx) => {
            await tx.receipt.update({ where: { id: r.id }, data: { fileDeletedAt: now } });
            await audit(tx, {
              orgId: org.id,
              actorId: null,
              action: 'receipt.purged',
              entityType: 'Receipt',
              entityId: r.id,
              after: { reason: 'retention', retentionDays: org.receiptRetentionDays },
            });
          });
          out.receiptFilesRemoved++;
        } catch {
          out.receiptFilesFailed++; // left as it was; the next run tries again
        }
      }
    }

    if (org.chatRetentionDays != null) {
      const where = {
        organizationId: org.id,
        createdAt: { lt: days(org.chatRetentionDays) },
        status: { in: [...FINISHED_MESSAGE] },
        OR: [{ text: { not: null } }, { attachmentRef: { not: Prisma.DbNull } }],
      };
      const count = opts.dryRun
        ? await prisma.inboundMessage.count({ where })
        : (await prisma.inboundMessage.updateMany({ where, data: { text: null, attachmentRef: Prisma.DbNull, replies: [] } })).count;
      out.chatMessagesCleared += count;
    }
  }
  return out;
}

/** Runs the retention job once a day while the server is up. Off unless RETENTION_JOB_ENABLED=true. */
export function startRetentionJob(everyMs = 24 * 60 * 60 * 1000): () => void {
  if (process.env.RETENTION_JOB_ENABLED !== 'true') return () => undefined;
  const run = () =>
    runRetention()
      .then((s) => console.log(`[retention] files removed=${s.receiptFilesRemoved} failed=${s.receiptFilesFailed} chat cleared=${s.chatMessagesCleared}`))
      .catch((e) => console.warn('[retention] run failed:', (e as Error).message));
  const first = setTimeout(run, 60_000);
  const timer = setInterval(run, everyMs);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
