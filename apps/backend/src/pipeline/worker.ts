// The queue worker. The queue is the InboundMessage table itself (no extra service, and no extra database connections,
// which matters on the small connection pool of a hosted database). One process runs the worker; it takes the oldest
// waiting messages, processes them one at a time, and retries a failed message a few times before apologising.
import prisma from '@repo/db';
import { getAdapter, simulatorEnabled } from '../channels/types';
import { FAILED_APOLOGY } from './format';
import { processMessage } from './process';

const MAX_ATTEMPTS = 3;
const STUCK_MINUTES = 5;

export type Handler = (id: string) => Promise<unknown>;

/** Marks up to `limit` waiting messages as being processed and returns their ids, oldest first. */
export async function claimBatch(limit = 5): Promise<string[]> {
  // Simulator messages belong to the process that has the simulator switched on. Any other server sharing this
  // database (a second dev server, production) must leave them alone.
  const consoleOk = simulatorEnabled();
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "InboundMessage" SET "status" = 'PROCESSING', "attempts" = "attempts" + 1, "claimedAt" = now()
    WHERE "id" IN (
      SELECT "id" FROM "InboundMessage"
      WHERE (("status" = 'RECEIVED' AND "runAfter" <= now())
         OR ("status" = 'PROCESSING' AND "claimedAt" < now() - (${STUCK_MINUTES} * interval '1 minute')))
        AND ("channel" <> 'CONSOLE' OR ${consoleOk})
      ORDER BY "createdAt" ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING "id", "createdAt"`;
  // RETURNING does not keep the order of the sub-select, so restore it.
  return rows
    .sort((a, b) => +(a as unknown as { createdAt: Date }).createdAt - +(b as unknown as { createdAt: Date }).createdAt)
    .map((r) => r.id);
}

/** Runs one claimed message; records success, schedules a retry, or gives up with an apology. */
export async function runClaimed(id: string, handler: Handler = processMessage): Promise<void> {
  try {
    await handler(id);
    await prisma.inboundMessage.update({ where: { id }, data: { status: 'DONE', processedAt: new Date(), lastError: null } });
  } catch (e) {
    const row = await prisma.inboundMessage.findUnique({ where: { id } });
    if (!row) return;
    const reason = e instanceof Error ? e.name || 'Error' : 'Error';
    if (row.attempts < MAX_ATTEMPTS) {
      // Wait a little longer after each failure.
      await prisma.inboundMessage.update({
        where: { id },
        data: { status: 'RECEIVED', lastError: reason, runAfter: new Date(Date.now() + row.attempts * 10_000) },
      });
      return;
    }
    await prisma.inboundMessage.update({
      where: { id },
      data: { status: 'FAILED', lastError: reason, processedAt: new Date(), replies: [FAILED_APOLOGY] },
    });
    console.warn(`[worker] message ${id} failed after ${row.attempts} attempts (${reason})`);
    if (row.externalId) {
      try {
        await getAdapter(row.channel).send(row.externalId, FAILED_APOLOGY);
      } catch {
        /* nothing more to do */
      }
    }
  }
}

/** One pass: process whatever is waiting. Returns how many messages were handled. */
export async function processPending(handler: Handler = processMessage, limit = 5): Promise<number> {
  const ids = await claimBatch(limit);
  for (const id of ids) await runClaimed(id, handler);
  return ids.length;
}

/** Claims and runs one specific message right now (used by the development simulator). */
export async function runNow(id: string, handler: Handler = processMessage): Promise<void> {
  const claimed = await prisma.inboundMessage.updateMany({
    where: { id, status: 'RECEIVED' },
    data: { status: 'PROCESSING', attempts: { increment: 1 }, claimedAt: new Date() },
  });
  if (claimed.count) await runClaimed(id, handler);
}

/** Starts the background loop. Returns a function that stops it. */
export function startWorker(intervalMs = 2000, handler: Handler = processMessage): () => void {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      while ((await processPending(handler)) > 0) {
        /* keep going while there is work */
      }
    } catch (e) {
      console.warn('[worker] pass failed:', (e as Error).message);
    } finally {
      busy = false;
    }
  }, intervalMs);
  return () => clearInterval(timer);
}
