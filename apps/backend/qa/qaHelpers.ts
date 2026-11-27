// QA execution helpers. Everything under apps/backend/qa runs ONLY against the isolated local test
// database (Docker container "fet-qa-db" on 127.0.0.1:55432). The guard below refuses to run against
// any other database, so these tests can never touch the Neon / production data.
//
// Run:  node apps/backend/qa/run.mjs            (starts nothing; needs the container up and migrated)
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';

const url = process.env.DATABASE_URL ?? '';
const isLocalQaDb = /^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost):55432\/fet_qa(\?|$)/.test(url);
if (!isLocalQaDb) {
  throw new Error(
    'QA GUARD: DATABASE_URL is not the isolated test database (127.0.0.1:55432/fet_qa). Refusing to run.',
  );
}
// Defence in depth: the unpooled URL (used by Prisma migrations) must also be local.
if (process.env.DATABASE_URL_UNPOOLED && process.env.DATABASE_URL_UNPOOLED !== url) {
  throw new Error('QA GUARD: DATABASE_URL_UNPOOLED differs from DATABASE_URL. Refusing to run.');
}

export { startApp } from '../tests/helpers';
export type { Ctx, TestUser, Api } from '../tests/helpers';

const resultsFile = process.env.QA_RESULTS ?? path.resolve(__dirname, '../../../docs/qa/evidence/results.jsonl');
mkdirSync(path.dirname(resultsFile), { recursive: true });

export type Evidence = {
  /** Add one line of evidence (a request/response summary or a DB observation). */
  note: (line: string) => void;
  /** Mark the case as only partly executed, with the reason (for example email delivery or UI-only steps). */
  partial: (reason: string) => void;
};

const redact = (s: string) =>
  s
    .replace(/"token":"[^"]+"/g, '"token":"<redacted>"')
    .replace(/"password":"[^"]+"/g, '"password":"<redacted>"')
    .replace(/"(current|new)Password":"[^"]+"/g, '"$1Password":"<redacted>"');

export const short = (v: unknown, n = 170) => {
  const s = redact(typeof v === 'string' ? v : JSON.stringify(v));
  return s.length > n ? s.slice(0, n) + '…' : s;
};

/** One test case. The id must match the QA test case document; the result is written to the evidence file. */
export function qa(id: string, title: string, fn: (ev: Evidence) => Promise<void>) {
  it(`${id} ${title}`, async () => {
    const notes: string[] = [];
    let partialReason: string | null = null;
    const ev: Evidence = { note: (l) => notes.push(l), partial: (r) => (partialReason = r) };
    const started = new Date().toISOString();
    try {
      await fn(ev);
      write({ id, title, status: partialReason ? 'PARTIAL' : 'PASS', partial: partialReason, evidence: notes, started });
    } catch (e) {
      write({ id, title, status: 'FAIL', error: String((e as Error).message).slice(0, 600), evidence: notes, started });
      throw e;
    }
  });
}

function write(row: Record<string, unknown>) {
  appendFileSync(resultsFile, JSON.stringify({ ...row, finished: new Date().toISOString() }) + '\n');
}

/** Wrap Ctx.call so every request and response summary is added to the evidence. */
export function traced(call: (m: string, p: string, t?: string | null, b?: unknown) => Promise<any>, ev: Evidence) {
  return async (m: string, p: string, t?: string | null, b?: unknown) => {
    const r = await call(m, p, t, b);
    ev.note(`${m} ${p} -> ${r.status} ${short(r.body)}`);
    return r;
  };
}
