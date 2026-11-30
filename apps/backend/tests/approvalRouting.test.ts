import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canDecide, findManagerApprover, route, type RoutingMember } from '../src/approvalRouting';

const m = (id: string, managerId: string | null, over: Partial<RoutingMember> = {}): RoutingMember => ({
  id,
  managerId,
  active: true,
  role: 'MANAGER',
  ...over,
});
const map = (...ms: RoutingMember[]) => new Map(ms.map((x) => [x.id, x]));

describe('finding the approver above a submitter', () => {
  it('is the direct manager', () => {
    assert.equal(findManagerApprover(map(m('e', 'm', { role: 'EMPLOYEE' }), m('m', null)), 'e'), 'm');
  });
  it('skips a manager who left and goes up the chain', () => {
    assert.equal(findManagerApprover(map(m('e', 'm1', { role: 'EMPLOYEE' }), m('m1', 'm2', { active: false }), m('m2', null)), 'e'), 'm2');
  });
  it('skips people who are only employees by role', () => {
    assert.equal(findManagerApprover(map(m('e', 'x', { role: 'EMPLOYEE' }), m('x', 'm', { role: 'EMPLOYEE' }), m('m', null)), 'e'), 'm');
  });
  it('is null with no manager, with nobody active above, and never loops forever or returns the submitter', () => {
    assert.equal(findManagerApprover(map(m('e', null, { role: 'EMPLOYEE' })), 'e'), null);
    assert.equal(findManagerApprover(map(m('e', 'm', { role: 'EMPLOYEE' }), m('m', null, { active: false })), 'e'), null);
    assert.notEqual(findManagerApprover(map(m('a', 'b'), m('b', 'a')), 'a'), 'a');
  });
  it('a finance admin above counts as an approver', () => {
    assert.equal(findManagerApprover(map(m('e', 'f', { role: 'EMPLOYEE' }), m('f', null, { role: 'FINANCE_ADMIN' })), 'e'), 'f');
  });
});

describe('routing', () => {
  const members = map(m('e', 'm', { role: 'EMPLOYEE' }), m('m', null), m('lone', null, { role: 'EMPLOYEE' }));
  const base = { submitterId: 'e', members, needsReview: false, anyThresholdExceeded: false, autoApproveEnabled: true, hasActiveThreshold: true };

  it('approves automatically only when every condition holds', () => {
    assert.deepEqual(route(base), { kind: 'AUTO' });
    assert.notEqual(route({ ...base, autoApproveEnabled: false }).kind, 'AUTO', 'switched off');
    assert.notEqual(route({ ...base, hasActiveThreshold: false }).kind, 'AUTO', 'no threshold configured');
    assert.notEqual(route({ ...base, needsReview: true }).kind, 'AUTO', 'a rule asks for review');
    assert.notEqual(route({ ...base, anyThresholdExceeded: true }).kind, 'AUTO', 'over a threshold');
  });
  it('otherwise goes to the manager, or to the finance team when there is none', () => {
    assert.deepEqual(route({ ...base, autoApproveEnabled: false }), { kind: 'MANAGER', approverId: 'm' });
    assert.deepEqual(route({ ...base, autoApproveEnabled: false, submitterId: 'lone' }), { kind: 'FINANCE' });
  });
});

describe('who may decide', () => {
  const exp = { submitterId: 'e', submitterManagerId: 'm', approverId: 'm' };
  it('never the submitter, whatever their role', () => {
    for (const role of ['EMPLOYEE', 'MANAGER', 'FINANCE_ADMIN'] as const) {
      assert.deepEqual(canDecide({ ...exp, actor: { id: 'e', role } }), { ok: false, reason: 'SELF' });
    }
  });
  it('a finance admin (not the submitter) can decide anything, as the finance tier', () => {
    assert.deepEqual(canDecide({ ...exp, actor: { id: 'f', role: 'FINANCE_ADMIN' } }), { ok: true, tier: 'FINANCE' });
  });
  it('the assigned approver or the current manager can, as the manager tier; other managers cannot', () => {
    assert.deepEqual(canDecide({ ...exp, actor: { id: 'm', role: 'MANAGER' } }), { ok: true, tier: 'MANAGER' });
    assert.deepEqual(canDecide({ ...exp, approverId: 'top', actor: { id: 'top', role: 'MANAGER' } }), { ok: true, tier: 'MANAGER' });
    assert.deepEqual(canDecide({ ...exp, actor: { id: 'other', role: 'MANAGER' } }), { ok: false, reason: 'NOT_APPROVER' });
  });
  it('an employee-role person cannot, even if named as approver', () => {
    assert.deepEqual(canDecide({ ...exp, approverId: 'x', actor: { id: 'x', role: 'EMPLOYEE' } }), { ok: false, reason: 'NOT_APPROVER' });
  });
});
