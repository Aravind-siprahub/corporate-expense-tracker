import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeCorrections, summariseCorrections, type FinalValues } from '../src/aiCorrections';
import { startApp, type Ctx, type TestUser } from './helpers';

const PNG = (marker: string) =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(marker, 'utf8')]);

async function upload(baseUrl: string, token: string, buf: Buffer, name = 'receipt.png') {
  const fd = new FormData();
  fd.append('file', new Blob([new Uint8Array(buf)], { type: 'image/png' }), name);
  const res = await fetch(`${baseUrl}/corp/receipts`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: fd });
  return { status: res.status, body: (await res.json()) as any };
}

// ── pure functions ───────────────────────────────────────────────────────────
const ai = {
  fields: { merchant: 'Metro Taxi Service', expenseDate: '2026-11-20', amountMinor: 45_000, supplierGstin: null, invoiceNumber: 'TX-204', taxCgstMinor: null, taxSgstMinor: null, taxIgstMinor: null, taxTotalMinor: null },
  suggestedAccount: { code: '6100' },
};
const same: FinalValues = { merchant: 'metro taxi service ', expenseDate: '2026-11-20', amountMinor: 45_000, supplierGstin: null, invoiceNumber: 'tx-204', taxCgstMinor: null, taxSgstMinor: null, taxIgstMinor: null, taxTotalMinor: null, accountCode: '6100' };

describe('correction tracking (pure)', () => {
  it('nothing changed: no corrections, account accepted; case and spacing do not count', () => {
    const c = computeCorrections(ai, same)!;
    assert.deepEqual(c.corrected, []);
    assert.deepEqual(c.compared.sort(), ['amountMinor', 'expenseDate', 'invoiceNumber', 'merchant']);
    assert.deepEqual(c.account, { suggested: '6100', final: '6100', accepted: true });
  });
  it('lists exactly what was changed, with the AI value and the confirmed value', () => {
    const c = computeCorrections(ai, { ...same, amountMinor: 50_000, merchant: 'Sharma Cabs' })!;
    assert.deepEqual(c.corrected.map((x) => x.field).sort(), ['amountMinor', 'merchant']);
    assert.deepEqual(c.corrected.find((x) => x.field === 'amountMinor'), { field: 'amountMinor', ai: 45_000, final: 50_000 });
  });
  it('a field the AI left empty that the employee filled in counts as corrected; both empty is ignored', () => {
    const c = computeCorrections(ai, { ...same, supplierGstin: '27AAPFU0939F1ZV' })!;
    assert.ok(c.corrected.some((x) => x.field === 'supplierGstin'));
    assert.ok(!c.compared.includes('taxCgstMinor'));
  });
  it('a different or removed account is "not accepted"; no suggestion means nothing to judge', () => {
    assert.equal(computeCorrections(ai, { ...same, accountCode: '6200' })!.account.accepted, false);
    assert.equal(computeCorrections(ai, { ...same, accountCode: null })!.account.accepted, false);
    assert.equal(computeCorrections({ fields: ai.fields, suggestedAccount: null }, same)!.account.accepted, null);
  });
  it('returns null when the expense did not come from an AI reading', () => {
    assert.equal(computeCorrections(null, same), null);
    assert.equal(computeCorrections({}, same), null);
    assert.equal(computeCorrections('x', same), null);
  });
  it('rolls up to the percentages used for acceptance', () => {
    const a = computeCorrections(ai, same)!;
    const b = computeCorrections(ai, { ...same, amountMinor: 1 })!;
    const s = summariseCorrections([a, b]);
    assert.equal(s.confirmed, 2);
    assert.equal(s.untouched, 1);
    assert.deepEqual(s.perField.amountMinor, { compared: 2, unchanged: 1, pct: 50 });
    assert.deepEqual(s.perField.merchant, { compared: 2, unchanged: 2, pct: 100 });
    assert.equal(s.perField.supplierGstin.pct, null, 'never read, never compared');
    assert.deepEqual(s.account, { suggested: 2, accepted: 2, pct: 100 });
    assert.equal(summariseCorrections([]).account.pct, null);
  });
});

// ── the confirm / correct / discard flow ─────────────────────────────────────
describe('confirming an AI-read expense', () => {
  let t: Ctx;
  let fin: TestUser, mgr: TestUser, emp: TestUser, emp2: TestUser;
  let travel: any;

  before(async () => {
    process.env.AI_PROVIDER = 'fake';
    t = await startApp();
    [fin, mgr, emp, emp2] = await Promise.all(['Fin', 'Mgr', 'Emp', 'Emp2'].map((n) => t.register(n)));
    await t.createOrg(fin, 'Acme Pvt Ltd');
    await t.addMember(fin, mgr, 'MANAGER');
    await t.addMember(fin, emp, 'EMPLOYEE', mgr.memberId);
    await t.addMember(fin, emp2, 'EMPLOYEE', mgr.memberId);
    travel = (await t.call('POST', '/corp/accounts', fin.token, { code: '6100', name: 'Travel', description: 'Taxi, cab, Uber, Ola, flights' })).body;
    await t.call('POST', '/corp/accounts', fin.token, { code: '6200', name: 'Meals', description: 'Restaurants and dining' });
  });
  after(async () => t.close());

  /** Upload a taxi receipt and create the unconfirmed expense from it. */
  const scan = async (u: TestUser, marker = 'taxi receipt', over: Record<string, unknown> = {}) => {
    const up = await upload(t.baseUrl, u.token, PNG(marker));
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const r = await t.call('POST', '/corp/expenses/from-receipt', u.token, { receiptId: up.body.id, businessPurpose: 'Client visit', ...over });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return { expense: r.body, receiptId: up.body.id as string };
  };
  const detail = async (u: TestUser, id: string) => (await t.call('GET', `/corp/expenses/${id}`, u.token)).body;

  it('starts as NEEDS_CONFIRMATION: not submitted, not routed, nobody to approve it yet', async () => {
    const { expense } = await scan(emp);
    assert.equal(expense.status, 'NEEDS_CONFIRMATION');
    assert.equal(expense.glAccountId, travel.id, 'the suggested account is pre-selected');
    const d = await detail(emp, expense.id);
    assert.equal(d.waitingFor, null);
    assert.equal(d.policyCheck.preview, true, 'a live preview of the company rules before submitting');
    const queue = (await t.call('GET', '/corp/approvals?limit=100', mgr.token)).body.items.map((x: any) => x.id);
    assert.ok(!queue.includes(expense.id));
    assert.equal((await t.call('POST', `/corp/approvals/${expense.id}/decision`, mgr.token, { decision: 'APPROVED' })).status, 409);
  });

  it('confirming without changes records a clean reading and sends it for approval', async () => {
    const { expense } = await scan(emp);
    const r = await t.call('POST', `/corp/expenses/${expense.id}/submit`, emp.token);
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'PENDING_MANAGER_APPROVAL');
    const row = await t.prisma.expense.findUnique({ where: { id: expense.id } });
    assert.deepEqual(row.aiCorrections.corrected, []);
    assert.equal(row.aiCorrections.account.accepted, true);
    const actions = (await detail(emp, expense.id)).timeline.map((x: any) => x.action);
    assert.deepEqual(actions, ['expense.created_from_receipt', 'expense.confirmed', 'expense.submitted', 'expense.routed']);
    assert.equal((await detail(emp, expense.id)).waitingFor, 'Mgr');
  });

  it('the employee can correct fields first; the AI\'s own reading is kept, and the corrections are recorded', async () => {
    const { expense } = await scan(emp);
    const aiBefore = expense.aiExtractedJson;
    const patched = await t.call('PATCH', `/corp/expenses/${expense.id}`, emp.token, { amountMinor: 52_000, merchant: 'Sharma Cabs' });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.status, 'NEEDS_CONFIRMATION', 'editing does not submit');
    await t.call('POST', `/corp/expenses/${expense.id}/submit`, emp.token);
    const row = await t.prisma.expense.findUnique({ where: { id: expense.id } });
    assert.deepEqual(row.aiExtractedJson, aiBefore, 'the AI values are untouched');
    assert.equal(row.amountMinor, 52_000);
    const fields = row.aiCorrections.corrected.map((c: any) => c.field).sort();
    assert.deepEqual(fields, ['amountMinor', 'merchant']);
    assert.deepEqual(row.aiCorrections.corrected.find((c: any) => c.field === 'amountMinor'), { field: 'amountMinor', ai: 45_000, final: 52_000 });
    const audit = (await detail(emp, expense.id)).timeline.find((x: any) => x.action === 'expense.confirmed');
    assert.deepEqual(audit.after.correctedFields.sort(), ['amountMinor', 'merchant']);
  });

  it('changing the suggested account is recorded as not accepted', async () => {
    const meals = (await t.call('GET', '/corp/accounts', emp.token)).body.find((a: any) => a.code === '6200');
    const { expense } = await scan(emp);
    await t.call('PATCH', `/corp/expenses/${expense.id}`, emp.token, { glAccountId: meals.id });
    await t.call('POST', `/corp/expenses/${expense.id}/submit`, emp.token);
    const row = await t.prisma.expense.findUnique({ where: { id: expense.id } });
    assert.deepEqual(row.aiCorrections.account, { suggested: '6100', final: '6200', accepted: false });
  });

  it('an expense typed by hand has no corrections record', async () => {
    const r = await t.call('POST', '/corp/expenses', emp.token, {
      merchant: 'Manual Co', expenseDate: new Date(Date.now() - 86400000).toISOString().slice(0, 10), amountMinor: 1000, paymentMethod: 'UPI', businessPurpose: 'Manual entry', submit: true,
    });
    const row = await t.prisma.expense.findUnique({ where: { id: r.body.id } });
    assert.equal(row.aiCorrections, null);
  });

  describe('company rules at confirmation', () => {
    it('a BLOCK rule refuses the confirmation but keeps the employee\'s edits; fixing it lets it through', async () => {
      const rule = (await t.call('POST', '/corp/policies', fin.token, { name: 'Cap', type: 'PER_EXPENSE_LIMIT', params: { maxAmountMinor: 40_000 }, severity: 'BLOCK' })).body;
      const { expense } = await scan(emp); // the AI read 450.00, above the 400.00 cap
      const d = await detail(emp, expense.id);
      assert.equal(d.policyCheck.blocked, true, 'shown before they try');
      const refused = await t.call('POST', `/corp/expenses/${expense.id}/submit`, emp.token);
      assert.equal(refused.status, 422);
      assert.equal(refused.body.details.violations[0].policyName, 'Cap');
      assert.equal((await detail(emp, expense.id)).status, 'NEEDS_CONFIRMATION');
      await t.call('PATCH', `/corp/expenses/${expense.id}`, emp.token, { amountMinor: 38_000 });
      assert.equal((await t.call('POST', `/corp/expenses/${expense.id}/submit`, emp.token)).status, 200);
      await t.call('PATCH', `/corp/policies/${rule.id}`, fin.token, { active: false });
    });
  });

  describe('discarding', () => {
    it('removes the unconfirmed expense but keeps the receipt, which can be used again', async () => {
      const { expense, receiptId } = await scan(emp);
      assert.equal((await t.call('DELETE', `/corp/expenses/${expense.id}`, emp2.token)).status, 404, 'someone else cannot');
      assert.equal((await t.call('DELETE', `/corp/expenses/${expense.id}`, emp.token)).status, 204);
      assert.equal((await t.call('GET', `/corp/expenses/${expense.id}`, emp.token)).status, 404);
      const rc = await t.call('GET', `/corp/receipts/${receiptId}/extraction`, emp.token);
      assert.equal(rc.status, 200);
      assert.equal(rc.body.expenseId, null, 'the receipt is unlinked, not deleted');
      const again = await t.call('POST', '/corp/expenses/from-receipt', emp.token, { receiptId, businessPurpose: 'Second try' });
      assert.equal(again.status, 201);
      const audit = await t.prisma.auditLog.findMany({ where: { entityId: expense.id }, orderBy: { createdAt: 'asc' } });
      assert.deepEqual(audit.map((a: any) => a.action), ['expense.created_from_receipt', 'expense.discarded']);
    });
    it('a submitted expense cannot be discarded, only withdrawn', async () => {
      const { expense } = await scan(emp);
      await t.call('POST', `/corp/expenses/${expense.id}/submit`, emp.token);
      assert.equal((await t.call('DELETE', `/corp/expenses/${expense.id}`, emp.token)).status, 409);
      assert.equal((await t.call('POST', `/corp/expenses/${expense.id}/withdraw`, emp.token)).status, 200);
    });
    it('an unconfirmed expense can also be withdrawn', async () => {
      const { expense } = await scan(emp);
      assert.equal((await t.call('POST', `/corp/expenses/${expense.id}/withdraw`, emp.token)).body.status, 'WITHDRAWN');
    });
  });

  describe('AI accuracy numbers', () => {
    it('only finance can read them, and they add up from the confirmations', async () => {
      assert.equal((await t.call('GET', '/corp/ai/accuracy', emp.token)).status, 403);
      assert.equal((await t.call('GET', '/corp/ai/accuracy', mgr.token)).status, 403);
      assert.equal((await t.call('GET', '/corp/ai/accuracy')).status, 401);
      const s = (await t.call('GET', '/corp/ai/accuracy', fin.token)).body;
      // confirmed in this file: clean x2 (one in the first test, one in the discard test), amount+merchant corrected x1,
      // account changed x1, amount changed under the cap x1
      assert.equal(s.confirmed, 5);
      assert.equal(s.untouched, 2);
      assert.equal(s.perField.amountMinor.compared, 5);
      assert.equal(s.perField.amountMinor.unchanged, 3);
      assert.equal(s.perField.amountMinor.pct, 60);
      assert.equal(s.account.suggested, 5);
      assert.equal(s.account.accepted, 4);
      assert.equal(s.account.pct, 80);
    });
  });
});
