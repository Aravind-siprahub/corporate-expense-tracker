import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeAuditHash, stableStringify, verifyRows, type ChainFields } from '../src/auditChain';

const row = (n: number, prev: string | null) => {
  const f: ChainFields = {
    id: `id${n}`,
    organizationId: 'org1',
    actorId: 'm1',
    action: 'expense.submitted',
    entityType: 'Expense',
    entityId: `e${n}`,
    before: null,
    after: { status: 'PENDING_APPROVAL', amountMinor: 1000 + n },
    ip: '127.0.0.1',
    createdAt: new Date(`2026-12-01T10:00:0${n}.000Z`),
  };
  return { ...f, prevHash: prev, hash: computeAuditHash(prev, f) };
};
const chain = () => {
  const a = row(1, null);
  const b = row(2, a.hash);
  const c = row(3, b.hash);
  return [a, b, c];
};

describe('audit chain', () => {
  it('writes the same text for the same data whatever the key order', () => {
    assert.equal(stableStringify({ b: 1, a: { d: 2, c: [1, { z: 1, y: 2 }] } }), stableStringify({ a: { c: [1, { y: 2, z: 1 }], d: 2 }, b: 1 }));
    assert.equal(stableStringify({ a: undefined, b: 1 }), stableStringify({ b: 1 }));
  });
  it('an untouched history verifies', () => {
    const r = verifyRows(chain());
    assert.deepEqual({ ok: r.ok, checked: r.checked, unchained: r.unchained }, { ok: true, checked: 3, unchained: 0 });
  });
  it('an entry that was edited is found', () => {
    const rows = chain();
    rows[1] = { ...rows[1], after: { status: 'APPROVED', amountMinor: 1 } };
    const r = verifyRows(rows);
    assert.equal(r.ok, false);
    assert.deepEqual(r.problems, [{ id: 'id2', problem: 'HASH_MISMATCH' }]);
  });
  it('an entry that was removed is found', () => {
    const rows = chain();
    rows.splice(1, 1);
    const r = verifyRows(rows);
    assert.equal(r.ok, false);
    assert.deepEqual(r.problems, [{ id: 'id3', problem: 'BROKEN_LINK' }]);
  });
  it('an entry that was reordered is found', () => {
    const rows = chain();
    const r = verifyRows([rows[0], rows[2], rows[1]]);
    assert.equal(r.ok, false);
  });
  it('older entries without a hash are skipped and counted', () => {
    const legacy = { ...row(0, null), prevHash: null, hash: null };
    const r = verifyRows([legacy, ...chain()]);
    assert.deepEqual({ ok: r.ok, checked: r.checked, unchained: r.unchained }, { ok: true, checked: 3, unchained: 1 });
  });
  it('changing the time or the person also breaks the hash', () => {
    const [a] = chain();
    assert.notEqual(computeAuditHash(null, { ...a, createdAt: new Date('2026-12-02T00:00:00Z') }), a.hash);
    assert.notEqual(computeAuditHash(null, { ...a, actorId: 'm2' }), a.hash);
  });
});
