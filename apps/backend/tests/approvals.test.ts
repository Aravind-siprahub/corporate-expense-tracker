import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, type Ctx, type TestUser } from './helpers';

const yesterday = () => new Date(Date.now() - 86400000).toISOString().slice(0, 10);
const exp = (over: Record<string, unknown> = {}) => ({
  merchant: 'Taxi Co',
  expenseDate: yesterday(),
  amountMinor: 120_000,
  paymentMethod: 'UPI',
  businessPurpose: 'Client meeting',
  ...over,
});

describe('approval workflow', () => {
  let t: Ctx;
  let fin: TestUser, fin2: TestUser, top: TestUser, mgr: TestUser, mgr2: TestUser, emp: TestUser, emp2: TestUser, other: TestUser;

  before(async () => {
    t = await startApp();
    [fin, fin2, top, mgr, mgr2, emp, emp2, other] = await Promise.all(
      ['Fin', 'Fin2', 'Top', 'Mgr', 'Mgr2', 'Emp', 'Emp2', 'Other'].map((n) => t.register(n)),
    );
    await t.createOrg(fin, 'Acme Pvt Ltd');
    await t.addMember(fin, fin2, 'FINANCE_ADMIN');
    await t.addMember(fin, top, 'MANAGER');
    await t.addMember(fin, mgr, 'MANAGER', top.memberId);
    await t.addMember(fin, mgr2, 'MANAGER'); // unrelated manager
    await t.addMember(fin, emp, 'EMPLOYEE', mgr.memberId);
    await t.addMember(fin, emp2, 'EMPLOYEE'); // no manager
    await t.createOrg(other, 'Other Corp');
  });
  after(async () => t.close());

  const submit = async (u: TestUser, over: Record<string, unknown> = {}) => {
    const r = await t.call('POST', '/corp/expenses', u.token, exp({ submit: true, ...over }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const detail = async (u: TestUser, id: string) => (await t.call('GET', `/corp/expenses/${id}`, u.token)).body;
  const queue = async (u: TestUser, view = 'pending') => (await t.call('GET', `/corp/approvals?view=${view}&limit=100`, u.token)).body.items.map((x: any) => x.id);
  const decide = (u: TestUser, id: string, body: Record<string, unknown>) => t.call('POST', `/corp/approvals/${id}/decision`, u.token, body);
  const addPolicy = (body: Record<string, unknown>) => t.call('POST', '/corp/policies', fin.token, body);
  const clearRules = async () => {
    for (const p of (await t.call('GET', '/corp/policies', fin.token)).body.filter((x: any) => x.active)) {
      await t.call('PATCH', `/corp/policies/${p.id}`, fin.token, { active: false });
    }
  };

  describe('routing a submitted expense', () => {
    it('puts the latest submission first in the manager queue before applying the page limit', async () => {
      const older = await submit(emp);
      const newer = await submit(emp);
      await t.prisma.expense.update({ where: { id: older.id }, data: { submittedAt: new Date('2020-01-01') } });
      const path = '/corp/approvals?view=pending&limit=1';
      const first = await t.call('GET', path, mgr.token);
      const second = await t.call('GET', `${path}&page=2`, mgr.token);
      assert.equal(first.body.items[0].id, newer.id);
      assert.equal(second.body.items[0].id, older.id);
    });
    it('lets finance assign a backup reviewer and records the change', async () => {
      const e = await submit(emp);
      const path = `/corp/approvals/${e.id}/assign-reviewer`;
      assert.equal((await t.call('POST', path, mgr.token, { memberId: mgr2.memberId })).status, 403);
      assert.equal((await t.call('POST', path, fin.token, { memberId: emp.memberId })).status, 400);
      assert.equal((await t.call('POST', path, fin.token, { memberId: other.memberId })).status, 400);
      assert.equal((await t.call('POST', path, fin.token, { memberId: mgr2.memberId })).status, 204);
      assert.equal((await detail(emp, e.id)).waitingFor, 'Mgr2');
      assert.ok((await queue(mgr2)).includes(e.id));
      const log = await t.prisma.auditLog.findFirst({ where: {
        organizationId: fin.orgId, entityId: e.id, action: 'expense.reviewer_assigned',
      } });
      assert.equal(log?.actorId, fin.memberId);
    });
    it('goes to the submitter\'s manager and only that manager sees it in the pending queue', async () => {
      const e = await submit(emp);
      const d = await detail(emp, e.id);
      assert.equal(d.status, 'PENDING_MANAGER_APPROVAL');
      assert.equal(d.waitingFor, 'Mgr');
      assert.ok((await queue(mgr)).includes(e.id));
      assert.ok(!(await queue(fin)).includes(e.id));
      assert.ok(!(await queue(fin2)).includes(e.id));
      assert.ok(!(await queue(mgr2)).includes(e.id));
      assert.ok(!(await queue(top)).includes(e.id));
    });
    it('waits for a manager assignment when the submitter has no manager', async () => {
      const e = await submit(emp2);
      assert.equal((await detail(emp2, e.id)).waitingFor, 'A manager assignment');
      assert.ok(!(await queue(fin)).includes(e.id));
      assert.ok(!(await queue(mgr)).includes(e.id));
    });
    it('a manager\'s own expense goes directly to finance', async () => {
      const e = await submit(mgr);
      assert.equal((await detail(mgr, e.id)).waitingFor, 'The finance team');
      assert.equal(e.status, 'PENDING_FINANCE_APPROVAL');
      assert.ok(!(await queue(top)).includes(e.id));
      assert.ok((await queue(fin)).includes(e.id));
      assert.ok(!(await queue(mgr)).includes(e.id), 'never in your own queue');
    });
    it('an employee has no queue', async () => {
      assert.equal((await t.call('GET', '/corp/approvals', emp.token)).status, 403);
      assert.equal((await t.call('GET', '/corp/approvals')).status, 401);
    });
    it('skips a manager who left: it goes up the chain, and that approver can see and decide it', async () => {
      const mid = await t.register('Mid');
      await t.addMember(fin, mid, 'MANAGER', top.memberId);
      const emp3 = await t.register('Emp3');
      await t.addMember(fin, emp3, 'EMPLOYEE', mid.memberId);
      await t.call('PATCH', `/corp/employees/${mid.memberId}`, fin.token, { active: false });
      const e = await submit(emp3);
      assert.equal((await detail(emp3, e.id)).waitingFor, 'Top');
      assert.equal((await t.call('GET', `/corp/expenses/${e.id}`, top.token)).status, 200, 'the assigned approver can open it');
      assert.ok((await queue(top)).includes(e.id));
      assert.equal((await decide(top, e.id, { decision: 'APPROVED' })).status, 200);
    });
    it('a finance admin who submits cannot approve their own, but the other finance admin can', async () => {
      const e = await submit(fin);
      assert.ok(!(await queue(fin)).includes(e.id));
      assert.ok((await queue(fin2)).includes(e.id));
      const self = await decide(fin, e.id, { decision: 'APPROVED' });
      assert.equal(self.status, 403);
      assert.match(self.body.message, /own expense/);
      assert.equal((await decide(fin2, e.id, { decision: 'APPROVED' })).status, 200);
    });
    it('system-approves a clean expense from a lone finance admin', async () => {
      const e = await submit(other);
      const d = await detail(other, e.id);
      assert.equal(d.status, 'APPROVED');
      assert.equal(d.noEligibleApprover, false);
      assert.equal(d.approvals[0].tier, 'SYSTEM');
      assert.ok(!(await queue(other)).includes(e.id));
    });
    it('rechecks a previously pending expense once and only for its finance-admin owner', async () => {
      const draft = await t.call('POST', '/corp/expenses', other.token, exp({ submit: false }));
      assert.equal(draft.status, 201);
      const id = draft.body.id;
      await t.prisma.expense.update({
        where: { id },
        data: { status: 'PENDING_APPROVAL', submittedAt: new Date() },
      });
      const path = `/corp/expenses/${id}/recheck-approval`;
      assert.equal((await t.call('POST', path, emp.token)).status, 403);
      assert.equal((await t.call('POST', path, fin.token)).status, 404);
      const approved = await t.call('POST', path, other.token);
      assert.equal(approved.status, 200, JSON.stringify(approved.body));
      assert.equal(approved.body.status, 'APPROVED');
      assert.equal((await t.call('POST', path, other.token)).status, 409);
      assert.equal(await t.prisma.approval.count({ where: { expenseId: id, tier: 'SYSTEM' } }), 1);
    });
  });

  describe('deciding', () => {
    it('requires both stages and records each decision', async () => {
      const e = await submit(emp);
      assert.equal((await detail(mgr, e.id)).canDecide, true);
      assert.equal((await detail(emp, e.id)).canDecide, false);
      assert.equal((await decide(fin, e.id, { decision: 'APPROVED' })).status, 403);
      const r = await decide(mgr, e.id, { decision: 'APPROVED', comment: 'Looks fine' });
      assert.equal(r.status, 200);
      assert.equal(r.body.status, 'PENDING_FINANCE_APPROVAL');
      assert.ok((await queue(fin)).includes(e.id));
      assert.equal((await decide(fin, e.id, { decision: 'APPROVED' })).body.status, 'APPROVED');
      const d = await detail(emp, e.id);
      const managerDecision = d.approvals.find((a: { tier: string }) => a.tier === 'MANAGER');
      assert.equal(managerDecision.decidedBy, 'Mgr');
      assert.equal(managerDecision.comment, 'Looks fine');
      assert.equal(d.canDecide, false);
      assert.equal((await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { merchant: 'Changed' })).status, 409);
      assert.equal((await t.call('POST', `/corp/expenses/${e.id}/withdraw`, emp.token)).status, 409);
      assert.ok(!(await queue(mgr)).includes(e.id));
      assert.ok((await queue(mgr, 'decided')).includes(e.id));
    });
    it('a finance admin deciding is recorded as the finance tier', async () => {
      const e = await submit(emp);
      await decide(mgr, e.id, { decision: 'APPROVED' });
      await decide(fin, e.id, { decision: 'APPROVED' });
      assert.ok((await detail(emp, e.id)).approvals.some((a: { tier: string }) => a.tier === 'FINANCE'));
    });
    it('reject and clarification need a reason; approve does not', async () => {
      const e = await submit(emp);
      for (const decision of ['REJECTED', 'NEEDS_CLARIFICATION']) {
        assert.equal((await decide(mgr, e.id, { decision })).status, 400, decision + ' no comment');
        assert.equal((await decide(mgr, e.id, { decision, comment: 'no' })).status, 400, decision + ' too short');
        assert.equal((await decide(mgr, e.id, { decision, comment: '   ' })).status, 400, decision + ' blank');
      }
      assert.equal((await decide(mgr, e.id, { decision: 'MAYBE' })).status, 400);
      assert.equal((await decide(mgr, e.id, { decision: 'REJECTED', comment: 'x'.repeat(501) })).status, 400);
      assert.equal((await decide(mgr, e.id, { decision: 'APPROVED', status: 'APPROVED' })).status, 400, 'unknown fields refused');
      assert.equal((await decide(mgr, e.id, { decision: 'REJECTED', comment: 'Personal expense' })).body.status, 'REJECTED');
    });
    it('a rejected expense is final', async () => {
      const e = await submit(emp);
      await decide(mgr, e.id, { decision: 'REJECTED', comment: 'Not a business cost' });
      assert.equal((await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { merchant: 'Again' })).status, 409);
      assert.equal((await decide(mgr, e.id, { decision: 'APPROVED' })).status, 409);
    });
    it('finance can reject a manager submission only with a reason', async () => {
      const e = await submit(mgr);
      assert.equal(e.status, 'PENDING_FINANCE_APPROVAL');
      assert.equal((await decide(top, e.id, { decision: 'APPROVED' })).status, 404);
      assert.equal((await decide(fin, e.id, { decision: 'REJECTED' })).status, 400);
      const reason = 'The invoice does not match the claimed amount';
      assert.equal((await decide(fin, e.id, { decision: 'REJECTED', comment: reason })).body.status, 'REJECTED');
      assert.equal((await detail(mgr, e.id)).approvals[0].comment, reason);
      const audit = await t.prisma.auditLog.findFirst({ where: { entityId: e.id, action: 'expense.rejected' } });
      assert.equal(audit?.actorId, fin.memberId);
      assert.equal(audit?.after.actorRole, 'FINANCE_ADMIN');
      assert.ok(audit?.createdAt instanceof Date);
    });
    it('restarts manager review when an employee changes a claim before finance decides', async () => {
      const e = await submit(emp);
      assert.equal((await decide(mgr, e.id, { decision: 'APPROVED' })).body.status, 'PENDING_FINANCE_APPROVAL');
      const edited = await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { businessPurpose: 'Revised meeting details' });
      assert.equal(edited.body.status, 'PENDING_MANAGER_APPROVAL');
      assert.equal((await decide(fin, e.id, { decision: 'APPROVED' })).status, 403);
      assert.equal((await decide(mgr, e.id, { decision: 'APPROVED' })).body.status, 'PENDING_FINANCE_APPROVAL');
      assert.equal((await decide(fin, e.id, { decision: 'APPROVED' })).body.status, 'APPROVED');
    });
    it('a question sends it back; editing answers it and routes it to the manager again', async () => {
      const e = await submit(emp);
      assert.equal((await decide(mgr, e.id, { decision: 'NEEDS_CLARIFICATION', comment: 'Which client?' })).body.status, 'NEEDS_CLARIFICATION');
      const d1 = await detail(emp, e.id);
      assert.equal(d1.approvals[0].comment, 'Which client?');
      assert.ok(!(await queue(mgr)).includes(e.id), 'not in the queue while the employee answers');
      const back = await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { businessPurpose: 'Meeting with Tata team, Pune' });
      assert.equal(back.body.status, 'PENDING_MANAGER_APPROVAL');
      assert.ok((await queue(mgr)).includes(e.id));
      assert.equal((await decide(mgr, e.id, { decision: 'APPROVED' })).status, 200);
      assert.deepEqual((await detail(emp, e.id)).approvals.map((a: any) => a.decision), ['NEEDS_CLARIFICATION', 'APPROVED']);
    });
    it('a draft or withdrawn expense cannot be decided', async () => {
      const draft = (await t.call('POST', '/corp/expenses', emp.token, exp())).body;
      assert.equal((await decide(fin, draft.id, { decision: 'APPROVED' })).status, 409);
      const e = await submit(emp);
      await t.call('POST', `/corp/expenses/${e.id}/withdraw`, emp.token);
      assert.equal((await decide(fin, e.id, { decision: 'APPROVED' })).status, 409);
      assert.ok(!(await queue(fin)).includes(e.id));
    });
    it('the first of two simultaneous decisions wins', async () => {
      const e = await submit(emp);
      const manager = await Promise.all([decide(mgr, e.id, { decision: 'APPROVED' }), decide(mgr, e.id, { decision: 'APPROVED' })]);
      assert.equal(manager.filter((r) => r.status === 200).length, 1);
      const finance = await Promise.all([decide(fin, e.id, { decision: 'APPROVED' }), decide(fin2, e.id, { decision: 'APPROVED' })]);
      assert.deepEqual(finance.map((r) => r.status).sort(), [200, 409]);
      assert.equal((await detail(emp, e.id)).approvals.length, 2);
    });
  });

  describe('who is refused', () => {
    it('an unrelated manager gets "not found"; an employee is refused; another organisation gets "not found"', async () => {
      const e = await submit(emp);
      assert.equal((await decide(mgr2, e.id, { decision: 'APPROVED' })).status, 404);
      assert.equal((await decide(emp2, e.id, { decision: 'APPROVED' })).status, 403);
      assert.equal((await decide(other, e.id, { decision: 'APPROVED' })).status, 404);
      assert.equal((await decide(emp, e.id, { decision: 'APPROVED' })).status, 403);
      assert.equal((await t.call('POST', `/corp/approvals/${e.id}/decision`, null, { decision: 'APPROVED' })).status, 401);
    });
    it('a manager cannot approve their own expense even when it is routed to them as a fallback', async () => {
      const e = await submit(mgr);
      assert.equal((await decide(mgr, e.id, { decision: 'APPROVED' })).status, 403);
    });
    it('a deactivated manager loses access and finance can assign a backup', async () => {
      const m3 = await t.register('Mgr3');
      await t.addMember(fin, m3, 'MANAGER');
      const e3 = await t.register('Emp4');
      await t.addMember(fin, e3, 'EMPLOYEE', m3.memberId);
      const e = await submit(e3);
      await t.call('PATCH', `/corp/employees/${m3.memberId}`, fin.token, { active: false });
      assert.equal((await decide(m3, e.id, { decision: 'APPROVED' })).status, 403);
      assert.equal((await decide(fin, e.id, { decision: 'APPROVED' })).status, 403);
      assert.equal((await t.call('POST', `/corp/approvals/${e.id}/assign-reviewer`, fin.token, { memberId: mgr2.memberId })).status, 204);
      assert.equal((await decide(mgr2, e.id, { decision: 'APPROVED' })).status, 200);
    });
  });

  describe('the record', () => {
    it('is insert-only at the database, and audited', async () => {
      const e = await submit(emp);
      await decide(mgr, e.id, { decision: 'APPROVED' });
      const row = await t.prisma.approval.findFirst({ where: { expenseId: e.id } });
      await assert.rejects(t.prisma.approval.update({ where: { id: row.id }, data: { comment: 'edited' } }), /insert-only/);
      await assert.rejects(t.prisma.approval.delete({ where: { id: row.id } }), /insert-only/);
      const actions = (await t.prisma.auditLog.findMany({ where: { entityId: e.id }, orderBy: { createdAt: 'asc' } })).map((a: any) => a.action);
      assert.deepEqual(actions, ['expense.created', 'expense.submitted', 'expense.routed', 'expense.manager_approved']);
    });
    it('the database refuses a person-less decision that is not the automatic one', async () => {
      await assert.rejects(
        t.prisma.approval.create({ data: { organizationId: fin.orgId, expenseId: 'x', approverId: null, tier: 'MANAGER', decision: 'APPROVED' } }),
        /Approval_person_or_system|constraint/,
      );
    });
  });

  describe('automatic approval', () => {
    before(clearRules);
    const limit = (name: string, severity: string, max = 100_000) => addPolicy({ name, type: 'PER_EXPENSE_LIMIT', params: { maxAmountMinor: max }, severity });
    const setAuto = (on: boolean) => t.call('PATCH', '/corp/organization', fin.token, { autoApproveEnabled: on });

    it('is off by default: everything waits for a person, even with a threshold configured', async () => {
      assert.equal((await t.call('GET', '/corp/organization', fin.token)).body.autoApproveEnabled, false);
      await addPolicy({ name: 'Manager above ₹5,000', type: 'APPROVAL_THRESHOLD', params: { aboveMinor: 500_000 } });
      const e = await submit(emp, { amountMinor: 10_000 });
      assert.equal(e.status, 'PENDING_MANAGER_APPROVAL');
    });
    it('cannot be switched on without an approval threshold; only finance can switch it', async () => {
      await clearRules();
      assert.equal((await setAuto(true)).status, 400);
      assert.equal((await t.call('PATCH', '/corp/organization', mgr.token, { autoApproveEnabled: true })).status, 403);
      await addPolicy({ name: 'Manager above ₹5,000', type: 'APPROVAL_THRESHOLD', params: { aboveMinor: 500_000 } });
      assert.equal((await setAuto(true)).status, 200);
    });
    it('approves a clean expense below the threshold automatically, recorded as the system', async () => {
      const e = await submit(fin, { amountMinor: 500_000 }); // exactly the threshold: not above it
      assert.equal(e.status, 'APPROVED');
      const d = await detail(fin, e.id);
      assert.equal(d.approvals[0].tier, 'SYSTEM');
      assert.equal(d.approvals[0].decidedBy, 'Automatic approval');
      const actions = d.timeline.map((x: any) => x.action);
      assert.deepEqual(actions, ['expense.created', 'expense.submitted', 'expense.auto_approved']);
      assert.ok(!(await queue(mgr)).includes(e.id));
    });
    it('sends an expense above the threshold to a person', async () => {
      const e = await submit(emp, { amountMinor: 500_001 });
      assert.equal(e.status, 'PENDING_MANAGER_APPROVAL');
      assert.ok((await queue(mgr)).includes(e.id));
    });
    it('a rule that asks for review prevents automatic approval; a mere warning does not', async () => {
      const review = (await limit('Review cap', 'REQUIRE_REVIEW')).body;
      assert.equal((await submit(fin, { amountMinor: 120_000 })).status, 'PENDING_FINANCE_APPROVAL');
      await t.call('PATCH', `/corp/policies/${review.id}`, fin.token, { severity: 'WARN' });
      assert.equal((await submit(fin, { amountMinor: 120_001 })).status, 'APPROVED');
      await t.call('PATCH', `/corp/policies/${review.id}`, fin.token, { active: false });
    });
    it('fails safe: if the last threshold is switched off, nothing is approved automatically', async () => {
      const th = (await t.call('GET', '/corp/policies', fin.token)).body.find((p: any) => p.type === 'APPROVAL_THRESHOLD' && p.active);
      await t.call('PATCH', `/corp/policies/${th.id}`, fin.token, { active: false });
      assert.equal((await submit(emp, { amountMinor: 100 })).status, 'PENDING_MANAGER_APPROVAL');
      await t.call('PATCH', `/corp/policies/${th.id}`, fin.token, { active: true });
    });
    it('an answered employee clarification still requires a manager when automatic approval is enabled', async () => {
      await setAuto(false);
      const e = await submit(emp, { amountMinor: 100 });
      await decide(mgr, e.id, { decision: 'NEEDS_CLARIFICATION', comment: 'Please add detail' });
      await setAuto(true);
      const back = await t.call('PATCH', `/corp/expenses/${e.id}`, emp.token, { businessPurpose: 'Client meeting with details' });
      assert.equal(back.body.status, 'PENDING_MANAGER_APPROVAL');
      await setAuto(false);
    });
  });
});
