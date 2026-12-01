// Tamper evidence for the audit log. Every entry stores a hash of its own content plus the hash of the entry before it
// (per organisation), like a chain. Changing, removing or inserting an old entry breaks every hash after it, so
// verifyAuditChain can show that the history was altered. (The database already refuses UPDATE, DELETE and TRUNCATE
// on the log; this also reveals changes made by someone with direct database access who removed that protection.)
import { createHash } from 'node:crypto';

export interface ChainFields {
  id: string;
  organizationId: string;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  ip: string | null;
  createdAt: Date;
}

/** JSON with sorted keys, so the same data always gives the same text (the database may reorder keys). */
export function stableStringify(v: unknown): string {
  if (v === undefined || v === null) return 'null';
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

export function computeAuditHash(prevHash: string | null, f: ChainFields): string {
  const body = [
    prevHash ?? '',
    f.id,
    f.organizationId,
    f.actorId ?? '',
    f.action,
    f.entityType,
    f.entityId,
    stableStringify(f.before),
    stableStringify(f.after),
    f.ip ?? '',
    f.createdAt.toISOString(),
  ].join('\n');
  return createHash('sha256').update(body).digest('hex');
}

export type ChainProblem = { id: string; problem: 'HASH_MISMATCH' | 'BROKEN_LINK' };

/** Checks hashed entries in order. Older entries written before the chain existed (no hash) are skipped, and counted. */
export function verifyRows(rows: (ChainFields & { prevHash: string | null; hash: string | null })[]) {
  let checked = 0;
  let unchained = 0;
  let last: string | null = null;
  const problems: ChainProblem[] = [];
  for (const r of rows) {
    if (!r.hash) {
      unchained++;
      continue;
    }
    if ((r.prevHash ?? null) !== last) problems.push({ id: r.id, problem: 'BROKEN_LINK' });
    else if (computeAuditHash(r.prevHash, r) !== r.hash) problems.push({ id: r.id, problem: 'HASH_MISMATCH' });
    checked++;
    last = r.hash;
  }
  return { ok: problems.length === 0, checked, unchained, problems };
}
