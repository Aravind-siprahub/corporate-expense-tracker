import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, type Ctx, type TestUser } from './helpers';

const yesterday = () => new Date(Date.now() - 86400000).toISOString().slice(0, 10);
const exp = (over: Record<string, unknown> = {}) => ({
  merchant: 'Taxi Co',
  expenseDate: yesterday(),
  amountMinor: 120_000, // ₹1,200
  paymentMethod: 'UPI',
  businessPurpose: 'Client meeting',
  ...over,
});

describe('expense policies', () => {
  let t: Ctx;
  let fin: TestUser, mgr: TestUser, emp: TestUser, emp2: TestUser, other: TestUser;
  let meals: any, mealsChild: any, fuel: any;

  before(async () => {
    t = await startApp();
    [fin, mgr, emp, emp2, other] = await Promise.all(['Fin', 'Mgr', 'Emp', 'Emp2', 'Other'].map((n) => t.register(n)));
    await t.createOrg(fin, 'Acme Pvt Ltd');
    await t.addMember(fin, mgr, 'MANAGER');
    await t.addMember(fin, emp, 'EMPLOYEE', mgr.memberId);
    await t.addMember(fin, emp2, 'EMPLOYEE', mgr.memberId);
    await t.createOrg(other, 'Other Corp');
    meals = (await t.call('POST', '/corp/accounts', fin.token, { code: 'MEALS', name: 'Meals' })).body;
    mealsChild = (await t.call('POST', '/corp/accounts', fin.token, { code: 'MEALS-CL', name: 'Client meals', parentId: meals.id })).body;
    fuel = (await t.call('POST', '/corp/accounts', fin.token, { code: 'FUEL', name: 'Fuel' })).body;
  });
  after(async () => t.close());

  const addPolicy = (u: TestUser, body: Record<string, unknown>) => t.call('POST', '/corp/policies', u.token, body);
  const limit = (over: Record<string, unknown> = {}) => ({
    name: 'Meals limit',
    type: 'PER_EXPENSE_LIMIT',
    params: { maxAmountMinor: 100_000 },
    severity: 'WARN',
    ...over,
  });
  /** Switches off every rule of the organisation so each test starts clean. */
  const clearRules = async () => {
    const list = (await t.call('GET', '/corp/policies', fin.token)).body;
    for (const p of list.filter((x: any) => x.active)) await t.call('PATCH', `/corp/policies/${p.id}`, fin.token, { active: false });
  };

  describe('roles', () => {
    it('finance changes rules; a manager can read them; an employee cannot', async () => {
      assert.equal((await addPolicy(fin, limit({ name: 'Role test' }))).status, 201);
      assert.equal((await t.call('GET', '/corp/policies', mgr.token)).status, 200);
      assert.equal((await t.call('GET', '/corp/policies', emp.token)).status, 403);
      for (const u of [mgr, emp]) {
        assert.equal((await addPolicy(u, limit())).status, 403);
        assert.equal((await t.call('PATCH', '/corp/policies/x', u.token, { active: false })).status, 403);
        assert.equal((await t.call('DELETE', '/corp/policies/x', u.token)).status, 403);
        assert.equal((await t.call('POST', '/corp/policies/preview', u.token, { amountMinor: 100, expenseDate: yesterday() })).status, 403);
      }
      await clearRules();
    });
  });

  describe('creating and validating rules', () => {
    it('nothing is pre-filled: a new organisation has no rules', async () => {
      const list = (await t.call('GET', '/corp/policies', other.token)).body;
      assert.deepEqual(list, []);
    });
    it('checks the parameters for each type', async () => {
      const bad = async (body: Record<string, unknown>) => assert.equal((await addPolicy(fin, body)).status, 400, JSON.stringify(body));
      await bad(limit({ params: {} }));
      await bad(limit({ params: { maxAmountMinor: 0 } }));
      await bad(limit({ params: { maxAmountMinor: -5 } }));
      await bad(limit({ params: { maxAmountMinor: 10.5 } }));
      await bad(limit({ params: { maxAmountMinor: 100, extra: 1 } }));
      await bad(limit({ params: { aboveMinor: 100 } })); // wrong key for this type
      await bad(limit({ type: 'DUPLICATE_WINDOW', params: { days: 0 } }));
      await bad(limit({ type: 'DUPLICATE_WINDOW', params: { days: 31 } }));
      await bad(limit({ type: 'NOPE' }));
      await bad(limit({ name: 'x' }));
      await bad(limit({ severity: 'FATAL' }));
      await bad(limit({ version: 99 }));
      await bad(limit({ glAccountId: 'not-an-account' }));
      await bad(limit({ glAccountId: (await t.call('POST', '/corp/accounts', other.token, { code: 'THEIRS', name: 'Theirs' })).body.id }));
    });
    it('defaults to WARN and active; an approval threshold is always REQUIRE_REVIEW', async () => {
      const a = (await addPolicy(fin, { name: 'Default sev', type: 'GST_REQUIRED_ABOVE', params: { aboveMinor: 50_000 } })).body;
      assert.equal(a.severity, 'WARN');
      assert.equal(a.active, true);
      assert.equal(a.version, 1);
      const th = (await addPolicy(fin, { name: 'Manager above', type: 'APPROVAL_THRESHOLD', params: { aboveMinor: 500_000 }, severity: 'WARN' })).body;
      assert.equal(th.severity, 'REQUIRE_REVIEW');
      await clearRules();
    });
  });

  describe('versions', () => {
    it('every real change bumps the version; a no-op does not; type cannot change', async () => {
      const p = (await addPolicy(fin, limit({ name: 'Versioned' }))).body;
      const v2 = await t.call('PATCH', `/corp/policies/${p.id}`, fin.token, { params: { maxAmountMinor: 90_000 } });
      assert.equal(v2.body.version, 2);
      const same = await t.call('PATCH', `/corp/policies/${p.id}`, fin.token, { params: { maxAmountMinor: 90_000 } });
      assert.equal(same.body.version, 2);
      const v3 = await t.call('PATCH', `/corp/policies/${p.id}`, fin.token, { active: false });
      assert.equal(v3.body.version, 3);
      assert.equal((await t.call('PATCH', `/corp/policies/${p.id}`, fin.token, { type: 'DAILY_LIMIT' })).status, 400);
      assert.equal((await t.call('PATCH', `/corp/policies/${p.id}`, fin.token, { params: { aboveMinor: 5 } })).status, 400, 'params checked against the existing type');
      const audit = await t.prisma.auditLog.findMany({ where: { entityId: p.id }, orderBy: { createdAt: 'asc' } });
      assert.deepEqual(audit.map((a: any) => a.action), ['policy.created', 'policy.updated', 'policy.updated']);
      assert.equal(audit[1].before.params.maxAmountMinor, 100_000);
      assert.equal(audit[1].after.params.maxAmountMinor, 90_000);
    });
    it('another organisation cannot see or change my rules', async () => {
      const p = (await addPolicy(fin, limit({ name: 'Mine' }))).body;
      assert.ok(!(await t.call('GET', '/corp/policies', other.token)).body.some((x: any) => x.id === p.id));
      assert.equal((await t.call('PATCH', `/corp/policies/${p.id}`, other.token, { active: false })).status, 404);
      assert.equal((await t.call('DELETE', `/corp/policies/${p.id}`, other.token)).status, 404);
      await clearRules();
    });
  });

  describe('applying rules when an expense is submitted', () => {
    before(clearRules);

    it('WARN: submits, records the violation with rule name and version, and shows it', async () => {
      const p = (await addPolicy(fin, limit({ name: 'Meals limit', severity: 'WARN' }))).body;
      const r = await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true }));
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const d = (await t.call('GET', `/corp/expenses/${r.body.id}`, emp.token)).body;
      assert.equal(d.policyCheck.preview, false);
      assert.equal(d.policyCheck.violations.length, 1);
      assert.equal(d.policyCheck.violations[0].policyName, 'Meals limit');
      assert.equal(d.policyCheck.violations[0].policyVersion, 1);
      assert.equal(d.policyCheck.violations[0].severity, 'WARN');
      assert.match(d.policyCheck.violations[0].message, /₹1,000.*₹1,200/);

      // Changing the rule afterwards does not rewrite what the expense was checked against.
      await t.call('PATCH', `/corp/policies/${p.id}`, fin.token, { params: { maxAmountMinor: 5_000_000 } });
      const again = (await t.call('GET', `/corp/expenses/${r.body.id}`, emp.token)).body;
      assert.equal(again.policyCheck.violations[0].policyVersion, 1);
      assert.match(again.policyCheck.violations[0].message, /₹1,000/);
      await clearRules();
    });

    it('the violations are visible to the manager and finance, not to a stranger', async () => {
      await addPolicy(fin, limit({ name: 'Visible', severity: 'REQUIRE_REVIEW' }));
      const e = (await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true }))).body;
      for (const u of [emp, mgr, fin]) {
        const d = await t.call('GET', `/corp/expenses/${e.id}`, u.token);
        assert.equal(d.body.policyCheck.violations.length, 1, 'visible to ' + u.email);
      }
      assert.equal((await t.call('GET', `/corp/expenses/${e.id}`, emp2.token)).status, 404);
      await clearRules();
    });

    it('BLOCK: refuses to submit, saves nothing, and lists the problems', async () => {
      await addPolicy(fin, limit({ name: 'Hard cap', severity: 'BLOCK' }));
      const before = (await t.call('GET', '/corp/expenses?limit=100', emp.token)).body.total;
      const r = await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true }));
      assert.equal(r.status, 422);
      assert.equal(r.body.details.violations[0].policyName, 'Hard cap');
      assert.equal((await t.call('GET', '/corp/expenses?limit=100', emp.token)).body.total, before, 'nothing saved');
      // as a draft it is allowed, shows a preview, but cannot be submitted
      const draft = (await t.call('POST', '/corp/expenses', emp.token, exp())).body;
      const d = (await t.call('GET', `/corp/expenses/${draft.id}`, emp.token)).body;
      assert.equal(d.policyCheck.preview, true);
      assert.equal(d.policyCheck.blocked, true);
      const s = await t.call('POST', `/corp/expenses/${draft.id}/submit`, emp.token);
      assert.equal(s.status, 422);
      assert.equal((await t.call('GET', `/corp/expenses/${draft.id}`, emp.token)).body.status, 'DRAFT');
      // fixing the amount lets it through
      await t.call('PATCH', `/corp/expenses/${draft.id}`, emp.token, { amountMinor: 90_000 });
      assert.equal((await t.call('POST', `/corp/expenses/${draft.id}/submit`, emp.token)).status, 200);
      await clearRules();
    });

    it('a BLOCK rule also refuses an edit that would break it, keeping the old values', async () => {
      const e = (await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, amountMinor: 50_000 }))).body;
      await addPolicy(fin, limit({ name: 'Cap', severity: 'BLOCK' }));
      const r = await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { amountMinor: 500_000 });
      assert.equal(r.status, 422);
      assert.equal((await t.call('GET', `/corp/expenses/${e.id}`, emp.token)).body.amountMinor, 50_000);
      await clearRules();
    });

    it('editing a submitted expense re-checks it: a fixed expense loses its violation', async () => {
      await addPolicy(fin, limit({ name: 'Recheck', severity: 'WARN' }));
      const e = (await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true }))).body;
      assert.equal((await t.call('GET', `/corp/expenses/${e.id}`, emp.token)).body.policyCheck.violations.length, 1);
      await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { amountMinor: 80_000 });
      assert.equal((await t.call('GET', `/corp/expenses/${e.id}`, emp.token)).body.policyCheck.violations.length, 0);
      await clearRules();
    });

    it('switched-off rules are ignored', async () => {
      const p = (await addPolicy(fin, limit({ name: 'Off', severity: 'BLOCK' }))).body;
      await t.call('PATCH', `/corp/policies/${p.id}`, fin.token, { active: false });
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true }))).status, 201);
    });

    it('a rule scoped to an account applies to it and its sub-accounts only', async () => {
      await clearRules();
      await addPolicy(fin, limit({ name: 'Meals only', severity: 'BLOCK', glAccountId: meals.id }));
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, glAccountId: fuel.id }))).status, 201);
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true }))).status, 201, 'no account');
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, glAccountId: meals.id }))).status, 422);
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, glAccountId: mealsChild.id }))).status, 422, 'sub-account');
      await clearRules();
    });

    it('GST required above an amount, using the real GSTIN field', async () => {
      await addPolicy(fin, { name: 'GST above 500', type: 'GST_REQUIRED_ABOVE', params: { aboveMinor: 50_000 }, severity: 'BLOCK' });
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true }))).status, 422);
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, supplierGstin: '27AAPFU0939F1ZV' }))).status, 201);
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, amountMinor: 50_000 }))).status, 201, 'exactly the threshold');
      await clearRules();
    });

    it('daily limit counts the person\'s other live expenses that day, not other people\'s, drafts or withdrawn ones', async () => {
      await addPolicy(fin, { name: 'Daily', type: 'DAILY_LIMIT', params: { maxAmountMinor: 150_000 }, severity: 'BLOCK' });
      const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, expenseDate: day(3), amountMinor: 100_000 }))).status, 201);
      assert.equal((await t.call('POST', '/corp/expenses', emp2.token, exp({ submit: true, expenseDate: day(3), amountMinor: 100_000 }))).status, 201, 'other person');
      await t.call('POST', '/corp/expenses', emp.token, exp({ expenseDate: day(3), amountMinor: 100_000 })); // draft
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, expenseDate: day(3), amountMinor: 60_000 }))).status, 422, 'would be 1,600');
      const small = await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, expenseDate: day(3), amountMinor: 50_000 }));
      assert.equal(small.status, 201, 'exactly 1,500');
      await t.call('POST', `/corp/expenses/${small.body.id}/withdraw`, emp.token);
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, expenseDate: day(3), amountMinor: 50_000 }))).status, 201, 'withdrawn expense no longer counts');
      await clearRules();
    });

    it('duplicate window flags the same merchant and amount nearby', async () => {
      await addPolicy(fin, { name: 'Dup', type: 'DUPLICATE_WINDOW', params: { days: 3 }, severity: 'REQUIRE_REVIEW' });
      const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
      await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, merchant: 'Cafe Aroma', amountMinor: 33_300, expenseDate: day(6) }));
      const second = (await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, merchant: 'cafe aroma', amountMinor: 33_300, expenseDate: day(5) }))).body;
      const d = (await t.call('GET', `/corp/expenses/${second.id}`, emp.token)).body;
      assert.equal(d.policyCheck.violations[0].code, 'POSSIBLE_DUPLICATE');
      const far = (await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true, merchant: 'Cafe Aroma', amountMinor: 33_300, expenseDate: day(1) }))).body;
      assert.equal((await t.call('GET', `/corp/expenses/${far.id}`, emp.token)).body.policyCheck.violations.length, 0);
      await clearRules();
    });
  });

  describe('deleting rules', () => {
    it('an unused rule can be deleted; a rule applied to an expense can only be switched off', async () => {
      const unused = (await addPolicy(fin, limit({ name: 'Unused' }))).body;
      assert.equal((await t.call('DELETE', `/corp/policies/${unused.id}`, fin.token)).status, 204);
      const used = (await addPolicy(fin, limit({ name: 'Used' }))).body;
      await t.call('POST', '/corp/expenses', emp.token, exp({ submit: true }));
      assert.equal((await t.call('DELETE', `/corp/policies/${used.id}`, fin.token)).status, 409);
      await clearRules();
    });
  });

  describe('test a rule (preview)', () => {
    it('evaluates a sample expense without saving anything', async () => {
      await clearRules();
      const p = (await addPolicy(fin, limit({ name: 'Preview rule', severity: 'BLOCK', params: { maxAmountMinor: 100_000 } }))).body;
      const total = (await t.call('GET', '/corp/expenses?limit=100', fin.token)).body.total;
      const r = await t.call('POST', '/corp/policies/preview', fin.token, { amountMinor: 120_000, expenseDate: yesterday() });
      assert.equal(r.status, 200);
      assert.equal(r.body.blocked, true);
      assert.equal(r.body.violations[0].policyName, 'Preview rule');
      assert.equal((await t.call('POST', '/corp/policies/preview', fin.token, { amountMinor: 100_000, expenseDate: yesterday() })).body.violations.length, 0);
      assert.equal((await t.call('GET', '/corp/expenses?limit=100', fin.token)).body.total, total, 'nothing saved');
      // test one switched-off rule on purpose
      await t.call('PATCH', `/corp/policies/${p.id}`, fin.token, { active: false });
      assert.equal((await t.call('POST', '/corp/policies/preview', fin.token, { amountMinor: 120_000, expenseDate: yesterday() })).body.violations.length, 0);
      const one = await t.call('POST', '/corp/policies/preview', fin.token, { amountMinor: 120_000, expenseDate: yesterday(), ruleId: p.id });
      assert.equal(one.body.violations.length, 1);
      await clearRules();
    });
    it('rejects bad input and other organisations\' references', async () => {
      assert.equal((await t.call('POST', '/corp/policies/preview', fin.token, { amountMinor: 0, expenseDate: yesterday() })).status, 400);
      assert.equal((await t.call('POST', '/corp/policies/preview', fin.token, { amountMinor: 100, expenseDate: yesterday(), submitterId: other.memberId })).status, 400);
      const theirs = (await addPolicy(other, limit({ name: 'Theirs' }))).body;
      assert.equal((await t.call('POST', '/corp/policies/preview', fin.token, { amountMinor: 100, expenseDate: yesterday(), ruleId: theirs.id })).status, 404);
    });
  });
});
