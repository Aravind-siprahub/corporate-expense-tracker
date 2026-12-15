import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, type Ctx, type TestUser } from './helpers';

const todayIst = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const daysAgo = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
const good = (over: Record<string, unknown> = {}) => ({
  merchant: 'Taxi Co',
  expenseDate: daysAgo(1),
  amountMinor: 45000,
  paymentMethod: 'UPI',
  businessPurpose: 'Client meeting',
  ...over,
});

describe('manual expense submission', () => {
  let t: Ctx;
  let fin: TestUser, mgr: TestUser, emp: TestUser, emp2: TestUser, other: TestUser;

  before(async () => {
    t = await startApp();
    [fin, mgr, emp, emp2, other] = await Promise.all(['Fin', 'Mgr', 'Emp', 'Emp2', 'OtherOrgAdmin'].map((n) => t.register(n)));
    await t.createOrg(fin, 'Acme Pvt Ltd');
    await t.addMember(fin, mgr, 'MANAGER');
    await t.addMember(fin, emp, 'EMPLOYEE', mgr.memberId); // reports to mgr
    await t.addMember(fin, emp2, 'EMPLOYEE'); // reports to nobody
    await t.createOrg(other, 'Other Corp');
  });
  after(async () => t.close());

  const create = async (u: TestUser, over: Record<string, unknown> = {}) => {
    const r = await t.call('POST', '/corp/expenses', u.token, good(over));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };

  describe('creating', () => {
    it('replays concurrent requests for the same expense without duplicating the record', async () => {
      const payload = good({ requestId: 'finance-qa-retry-0001' });
      const results = await Promise.all([
        t.call('POST', '/corp/expenses', emp.token, payload),
        t.call('POST', '/corp/expenses', emp.token, payload),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
      assert.equal(results[0].body.id, results[1].body.id);
      const otherMember = await t.call('POST', '/corp/expenses', emp2.token, payload);
      assert.equal(otherMember.status, 201);
      assert.notEqual(otherMember.body.id, results[0].body.id);
    });
    it('saves a draft with the right fields and records who/where', async () => {
      const e = await create(emp);
      assert.equal(e.status, 'DRAFT');
      assert.equal(e.currency, 'INR');
      assert.equal(e.sourceChannel, 'APP');
      assert.equal(e.submitter.id, emp.memberId);
      assert.equal(e.amountMinor, 45000);
    });
    it('submit:true goes straight to pending approval and never auto-approves', async () => {
      const e = await create(emp, { submit: true, amountMinor: 100 });
      assert.equal(e.status, 'PENDING_MANAGER_APPROVAL');
      assert.ok(e.submittedAt);
    });
    it('rejects bad input with readable messages', async () => {
      const bad = async (over: Record<string, unknown>, re: RegExp) => {
        const r = await t.call('POST', '/corp/expenses', emp.token, good(over));
        assert.equal(r.status, 400, JSON.stringify(over));
        assert.match(r.body.message, re);
      };
      await bad({ amountMinor: 0 }, /amountMinor/);
      await bad({ amountMinor: -5 }, /amountMinor/);
      await bad({ amountMinor: 12.5 }, /amountMinor/);
      await bad({ amountMinor: 2_000_000_001 }, /amountMinor/);
      await bad({ merchant: '' }, /merchant/);
      await bad({ businessPurpose: 'x' }, /businessPurpose/);
      await bad({ paymentMethod: 'BITCOIN' }, /paymentMethod/);
      await bad({ expenseDate: '27-11-2026' }, /expenseDate/);
      await bad({ expenseDate: daysAgo(-2) }, /future/);
      await bad({ supplierGstin: '27AAPFU0939F1ZX' }, /GSTIN/);
      await bad({ taxIgstMinor: 100, taxCgstMinor: 50 }, /either CGST and SGST/);
      await bad({ taxCgstMinor: 100, taxSgstMinor: 100, taxTotalMinor: 300 }, /must equal/);
      await bad({ taxTotalMinor: 99999999 }, /more than the amount/);
    });
    it('rejects fields the client must not set (status, submitter, source, organisation)', async () => {
      for (const extra of [{ status: 'APPROVED' }, { submitterId: mgr.memberId }, { sourceChannel: 'WHATSAPP' }, { organizationId: other.orgId }]) {
        const r = await t.call('POST', '/corp/expenses', emp.token, good(extra));
        assert.equal(r.status, 400, JSON.stringify(extra));
      }
    });
    it('accepts a valid GSTIN and consistent tax details; GSTIN is optional', async () => {
      const e = await create(emp, {
        supplierGstin: '27aapfu0939f1zv',
        invoiceNumber: 'INV-1',
        taxCgstMinor: 3000,
        taxSgstMinor: 3000,
        taxTotalMinor: 6000,
        amountMinor: 46000,
      });
      assert.equal(e.supplierGstin, '27AAPFU0939F1ZV');
      assert.equal(e.taxTotalMinor, 6000);
    });
    it('the date is judged in India time: today is fine, tomorrow is not', async () => {
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, good({ expenseDate: todayIst() }))).status, 201);
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, good({ expenseDate: daysAgo(-1) }))).status, 400);
    });
    it('requires login and organisation membership', async () => {
      assert.equal((await t.call('POST', '/corp/expenses', null, good())).status, 401);
      const loner = await t.register('Loner');
      assert.equal((await t.call('POST', '/corp/expenses', loner.token, good())).status, 403);
    });
  });

  describe('who can see what', () => {
    let empExp: any, emp2Exp: any, mgrExp: any, otherExp: any;
    before(async () => {
      empExp = await create(emp, { merchant: 'Emp Expense' });
      emp2Exp = await create(emp2, { merchant: 'Emp2 Expense' });
      mgrExp = await create(mgr, { merchant: 'Mgr Expense' });
      otherExp = await create(other, { merchant: 'Other Org Expense' });
    });
    const ids = async (u: TestUser, qs = '') => (await t.call('GET', `/corp/expenses?limit=100${qs}`, u.token)).body.items.map((x: any) => x.id);

    it('employee sees only their own', async () => {
      const list = await ids(emp);
      assert.ok(list.includes(empExp.id));
      assert.ok(!list.includes(emp2Exp.id) && !list.includes(mgrExp.id));
      assert.equal((await t.call('GET', `/corp/expenses/${emp2Exp.id}`, emp.token)).status, 404);
    });
    it('manager sees own and direct reports, not other staff', async () => {
      const list = await ids(mgr);
      assert.ok(list.includes(mgrExp.id) && list.includes(empExp.id));
      assert.ok(!list.includes(emp2Exp.id));
      assert.equal((await t.call('GET', `/corp/expenses/${empExp.id}`, mgr.token)).status, 200);
      assert.equal((await t.call('GET', `/corp/expenses/${emp2Exp.id}`, mgr.token)).status, 404);
    });
    it('scope=mine narrows a manager to their own', async () => {
      const list = await ids(mgr, '&scope=mine');
      assert.ok(list.includes(mgrExp.id) && !list.includes(empExp.id));
    });
    it('finance sees everyone in the organisation, and nothing from another organisation', async () => {
      const list = await ids(fin);
      for (const e of [empExp, emp2Exp, mgrExp]) assert.ok(list.includes(e.id));
      assert.ok(!list.includes(otherExp.id));
    });
    it('another organisation gets 404 for read and for every change', async () => {
      for (const [m, p] of [['GET', ''], ['PATCH', ''], ['POST', '/submit'], ['POST', '/withdraw'], ['DELETE', '']] as const) {
        const r = await t.call(m, `/corp/expenses/${empExp.id}${p}`, other.token, m === 'PATCH' ? { merchant: 'Hacked' } : undefined);
        assert.equal(r.status, 404, `${m}${p}`);
      }
    });
    it('a viewer who is not the owner cannot change it (403), even a finance admin', async () => {
      assert.equal((await t.call('PATCH', `/corp/expenses/${empExp.id}`, mgr.token, { merchant: 'Edited by boss' })).status, 403);
      assert.equal((await t.call('POST', `/corp/expenses/${empExp.id}/submit`, fin.token)).status, 403);
      assert.equal((await t.call('DELETE', `/corp/expenses/${empExp.id}`, fin.token)).status, 403);
    });
    it('the organisation is never taken from the request', async () => {
      const r = await t.call('GET', `/corp/expenses?organizationId=${other.orgId}&limit=100`, emp.token);
      assert.ok(!r.body.items.some((x: any) => x.id === otherExp.id));
    });
  });

  describe('lifecycle', () => {
    it('draft → submit → withdraw, with a timeline', async () => {
      const e = await create(emp);
      const s = await t.call('POST', `/corp/expenses/${e.id}/submit`, emp.token);
      assert.equal(s.body.status, 'PENDING_MANAGER_APPROVAL');
      assert.equal((await t.call('POST', `/corp/expenses/${e.id}/submit`, emp.token)).status, 409, 'cannot submit twice');
      const w = await t.call('POST', `/corp/expenses/${e.id}/withdraw`, emp.token);
      assert.equal(w.body.status, 'WITHDRAWN');
      assert.equal((await t.call('POST', `/corp/expenses/${e.id}/withdraw`, emp.token)).status, 409);
      const d = await t.call('GET', `/corp/expenses/${e.id}`, emp.token);
      assert.deepEqual(d.body.timeline.map((x: any) => x.action), ['expense.created', 'expense.submitted', 'expense.routed', 'expense.withdrawn']);
      assert.equal(d.body.timeline[0].actor, 'Emp');
    });
    it('only drafts can be deleted', async () => {
      const draft = await create(emp);
      assert.equal((await t.call('DELETE', `/corp/expenses/${draft.id}`, emp.token)).status, 204);
      assert.equal((await t.call('GET', `/corp/expenses/${draft.id}`, emp.token)).status, 404);
      const sub = await create(emp, { submit: true });
      assert.equal((await t.call('DELETE', `/corp/expenses/${sub.id}`, emp.token)).status, 409);
    });
    it('final states cannot be edited, submitted or withdrawn', async () => {
      for (const status of ['APPROVED', 'REJECTED', 'WITHDRAWN']) {
        const e = await create(emp, { submit: true });
        await t.prisma.expense.update({ where: { id: e.id }, data: { status } });
        assert.equal((await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { merchant: 'Changed' })).status, 409, status);
        assert.equal((await t.call('POST', `/corp/expenses/${e.id}/withdraw`, emp.token)).status, 409, status);
        assert.equal((await t.call('POST', `/corp/expenses/${e.id}/submit`, emp.token)).status, 409, status);
      }
    });
    it('a clarification request is answered by editing, which re-submits', async () => {
      const e = await create(emp, { submit: true });
      await t.prisma.expense.update({ where: { id: e.id }, data: { status: 'NEEDS_CLARIFICATION' } });
      const r = await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { businessPurpose: 'Client meeting at Pune office' });
      assert.equal(r.body.status, 'PENDING_MANAGER_APPROVAL');
    });
  });

  describe('editing', () => {
    it('edits a draft freely; no-op edits change nothing and write no audit entry', async () => {
      const e = await create(emp);
      const r = await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { amountMinor: 50000, projectRef: 'PRJ-9' });
      assert.equal(r.status, 200);
      assert.equal(r.body.amountMinor, 50000);
      assert.equal(r.body.status, 'DRAFT');
      const again = await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { amountMinor: 50000 });
      assert.equal(again.status, 200);
      const d = await t.call('GET', `/corp/expenses/${e.id}`, emp.token);
      assert.equal(d.body.timeline.filter((x: any) => x.action === 'expense.updated').length, 1);
    });
    it('editing a key field of a submitted expense keeps it pending and audits the reset with before/after', async () => {
      const e = await create(emp, { submit: true });
      const r = await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { amountMinor: 99900 });
      assert.equal(r.body.status, 'PENDING_MANAGER_APPROVAL');
      const d = await t.call('GET', `/corp/expenses/${e.id}`, emp.token);
      const ev = d.body.timeline.find((x: any) => x.action === 'expense.updated');
      assert.equal(ev.before.amountMinor, 45000);
      assert.equal(ev.after.amountMinor, 99900);
      assert.equal(ev.after.approvalReset, true);
    });
    it('editing a submitted expense routes the revised version for review', async () => {
      const e = await create(emp, { submit: true });
      await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { projectRef: 'PRJ-1' });
      const d = await t.call('GET', `/corp/expenses/${e.id}`, emp.token);
      assert.equal(d.body.timeline.find((x: any) => x.action === 'expense.updated').after.approvalReset, true);
    });
    it('cross-field rules apply to the result of the edit', async () => {
      const e = await create(emp, { amountMinor: 10000, taxTotalMinor: 1800 });
      assert.equal((await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { amountMinor: 1000 })).status, 400, 'tax would exceed amount');
      assert.equal((await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { expenseDate: daysAgo(-3) })).status, 400);
      assert.equal((await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, {})).status, 400);
      assert.equal((await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { status: 'APPROVED' })).status, 400);
    });
    it('optional fields can be cleared with null', async () => {
      const e = await create(emp, { projectRef: 'PRJ-1' });
      const r = await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { projectRef: null });
      assert.equal(r.body.projectRef, null);
    });
  });

  describe('listing', () => {
    it('filters by status, date range and text, and paginates', async () => {
      const u = await t.register('Lister');
      await t.addMember(fin, u, 'EMPLOYEE');
      await create(u, { merchant: 'Alpha Cabs', expenseDate: daysAgo(10) });
      await create(u, { merchant: 'Beta Hotel', expenseDate: daysAgo(5), submit: true });
      await create(u, { merchant: 'Gamma Meals', expenseDate: daysAgo(1), businessPurpose: 'Team lunch' });
      const all = await t.call('GET', '/corp/expenses', u.token);
      assert.equal(all.body.total, 3);
      assert.deepEqual(all.body.items.map((x: any) => x.merchant), ['Gamma Meals', 'Beta Hotel', 'Alpha Cabs'], 'newest first');
      assert.equal((await t.call('GET', '/corp/expenses?status=PENDING_APPROVAL', u.token)).body.total, 1);
      assert.equal((await t.call('GET', `/corp/expenses?from=${daysAgo(6)}&to=${daysAgo(2)}`, u.token)).body.total, 1);
      assert.equal((await t.call('GET', '/corp/expenses?q=lunch', u.token)).body.items[0].merchant, 'Gamma Meals');
      assert.equal((await t.call('GET', '/corp/expenses?q=ALPHA', u.token)).body.total, 1);
      const p2 = await t.call('GET', '/corp/expenses?limit=2&page=2', u.token);
      assert.equal(p2.body.items.length, 1);
      assert.equal(p2.body.total, 3);
    });
    it('rejects an out-of-range page size and an unknown status', async () => {
      assert.equal((await t.call('GET', '/corp/expenses?limit=500', emp.token)).status, 400);
      assert.equal((await t.call('GET', '/corp/expenses?status=DONE', emp.token)).status, 400);
    });
  });

  it('money is stored as integer paise with database-level guards', async () => {
    const e = await create(emp);
    await assert.rejects(t.prisma.expense.update({ where: { id: e.id }, data: { amountMinor: 0 } }), /Expense_amount_positive|constraint/);
  });
});
