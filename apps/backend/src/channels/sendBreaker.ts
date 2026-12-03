// Stops the service from hammering a WhatsApp account that Meta has told us is locked.
//
// When Meta reports a delivery as failed with 131031 ("Business Account locked"), further sends cannot succeed and each
// one only adds to the pile of failures on an account that is already being restricted. So sending is paused for a while.
// Nothing is lost: every message that would have been sent is recorded as "not sent" in the audit log, and email notices
// still go out. After the pause ONE message is allowed through as a probe; if Meta reports another 131031 the pause starts
// again, and if it does not, sending simply carries on.
//
// The pause survives a restart: it is rebuilt from the audit log (the delivery failure Meta reported).
//   WHATSAPP_PAUSE_MINUTES  how long to pause after a lock report. Default 60. 0 turns the pause off.
import prisma from '@repo/db';

/** Meta error codes that mean "the account cannot send", so more attempts are pointless for now. */
export const LOCK_CODES = [131031];

const DEFAULT_MINUTES = 60;

export const pauseMinutes = (env: NodeJS.ProcessEnv = process.env): number => {
  const raw = env.WHATSAPP_PAUSE_MINUTES?.trim();
  if (!raw) return DEFAULT_MINUTES;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MINUTES;
};

let pausedUntil = 0;
let loaded = false;

export function tripSendBreaker(code: number | null, now = Date.now(), env: NodeJS.ProcessEnv = process.env): void {
  if (code === null || !LOCK_CODES.includes(code)) return;
  const until = now + pauseMinutes(env) * 60_000;
  if (until > pausedUntil) pausedUntil = until;
}

/** Rebuilds the pause from the audit log, once per process, so a restart does not forget a lock Meta reported minutes ago. */
export async function loadSendBreaker(now = Date.now(), env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (loaded) return;
  loaded = true;
  const minutes = pauseMinutes(env);
  if (minutes <= 0) return;
  try {
    const since = new Date(now - minutes * 60_000);
    const rows = await prisma.auditLog.findMany({
      where: { action: 'channel.delivery_failed', createdAt: { gt: since } },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { createdAt: true, after: true },
    });
    for (const r of rows) {
      const code = (r.after as { code?: number } | null)?.code ?? null;
      if (code !== null && LOCK_CODES.includes(code)) {
        tripSendBreaker(code, r.createdAt.getTime(), env);
        break; // the newest lock report is the one that counts
      }
    }
  } catch {
    /* if the log cannot be read the pause simply starts empty; Meta's next failure report sets it again */
  }
}

/** Seconds left of the pause, or 0 when sending is allowed. */
export function sendPauseRemaining(now = Date.now()): number {
  return pausedUntil > now ? Math.ceil((pausedUntil - now) / 1000) : 0;
}

/** Throws when sending is paused. Used by the WhatsApp adapter just before it would call Meta. */
export async function assertSendingAllowed(now = Date.now()): Promise<void> {
  await loadSendBreaker(now);
  const left = sendPauseRemaining(now);
  if (left > 0) {
    throw new Error(`WhatsApp sending is paused for ${Math.ceil(left / 60)} more minute(s): Meta reported the account locked (131031). Not attempted.`);
  }
}

/** For tests. */
export function resetSendBreaker(): void {
  pausedUntil = 0;
  loaded = false;
}
