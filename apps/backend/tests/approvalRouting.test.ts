import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canDecide, decisionStatus, findManagerApprover, route, type RoutingMember } from '../src/approvalRouting';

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
  it('a finance admin cannot fill the manager stage', () => {
    assert.equal(findManagerApprover(map(m('e', 'f', { role: 'EMPLOYEE' }), m('f', null, { role: 'FINANCE_ADMIN' })), 'e'), null);
  });
});

describe('routing', () => {
  const admin = m('fin', null, { role: 'FINANCE_ADMIN' });
  const members = map(admin, { ...admin, id: 'fin2' }, m('e', 'm', { role: 'EMPLOYEE' }), m('m', null), m('lone', null, { role: 'EMPLOYEE' }));
  const base = { submitterId: 'fin', members, needsReview: false, anyThresholdExceeded: false, autoApproveEnabled: true, hasActiveThreshold: true };

  it('approves automatically only when every condition holds', () => {
    assert.deepEqual(route(base), { kind: 'AUTO' });
    assert.notEqual(route({ ...base, autoApproveEnabled: false }).kind, 'AUTO', 'switched off');
    assert.notEqual(route({ ...base, hasActiveThreshold: false }).kind, 'AUTO', 'no threshold configured');
    assert.notEqual(route({ ...base, needsReview: true }).kind, 'AUTO', 'a rule asks for review');
    assert.notEqual(route({ ...base, anyThresholdExceeded: true }).kind, 'AUTO', 'over a threshold');
  });
  it('requires manager review for employees and routes managers directly to finance', () => {
    assert.deepEqual(route({ ...base, submitterId: 'e' }), { kind: 'MANAGER', approverId: 'm' });
    assert.deepEqual(route({ ...base, autoApproveEnabled: false, submitterId: 'lone' }), { kind: 'MANAGER', approverId: null });
    assert.deepEqual(route({ ...base, submitterId: 'm' }), { kind: 'FINANCE' });
  });
  it('system-approves clean claims only when a finance admin has no other eligible reviewer', () => {
    const admin = m('fin', null, { role: 'FINANCE_ADMIN' });
    const input = { ...base, submitterId: 'fin', autoApproveEnabled: false, hasActiveThreshold: false, members: map(admin) };
    assert.deepEqual(route(input), { kind: 'AUTO', reason: 'SOLE_FINANCE_ADMIN' });
    assert.deepEqual(route({ ...input, needsReview: true }), { kind: 'FINANCE' });
    assert.deepEqual(route({ ...input, anyThresholdExceeded: true }), { kind: 'FINANCE' });
    assert.deepEqual(route({ ...input, members: map(admin, m('fin2', null, { role: 'FINANCE_ADMIN' })) }), { kind: 'FINANCE' });
    assert.deepEqual(route({ ...input, members: map({ ...admin, managerId: 'm' }, m('m', null)) }), { kind: 'AUTO', reason: 'SOLE_FINANCE_ADMIN' });
  });
  it('system-approves manager receipts and sends employee receipts to their manager', () => {
    const input = { ...base, hasReceipt: true, autoApproveEnabled: false };
    assert.deepEqual(route({ ...input, submitterId: 'm' }), { kind: 'AUTO', reason: 'MANAGER_RECEIPT' });
    assert.deepEqual(route({ ...input, submitterId: 'e' }), { kind: 'MANAGER', approverId: 'm' });
  });
});

describe('who may decide', () => {
  const exp = { submitterId: 'e', stage: 'PENDING_MANAGER_APPROVAL' as const, approverId: 'm' };
  it('never the submitter, whatever their role', () => {
    for (const role of ['EMPLOYEE', 'MANAGER', 'FINANCE_ADMIN'] as const) {
      assert.deepEqual(canDecide({ ...exp, actor: { id: 'e', role } }), { ok: false, reason: 'SELF' });
    }
  });
  it('a finance admin can decide only after the finance stage starts', () => {
    const actor = { id: 'f', role: 'FINANCE_ADMIN' } as const;
    assert.deepEqual(canDecide({ ...exp, actor }), { ok: false, reason: 'NOT_APPROVER' });
    assert.deepEqual(canDecide({ ...exp, actor, stage: 'PENDING_FINANCE_APPROVAL', approverId: null }), { ok: true, tier: 'FINANCE' });
  });
  it('only the assigned manager can decide at the manager stage', () => {
    assert.deepEqual(canDecide({ ...exp, actor: { id: 'm', role: 'MANAGER' } }), { ok: true, tier: 'MANAGER' });
    assert.deepEqual(canDecide({ ...exp, approverId: 'top', actor: { id: 'top', role: 'MANAGER' } }), { ok: true, tier: 'MANAGER' });
    assert.deepEqual(canDecide({ ...exp, actor: { id: 'other', role: 'MANAGER' } }), { ok: false, reason: 'NOT_APPROVER' });
  });
  it('an employee-role person cannot, even if named as approver', () => {
    assert.deepEqual(canDecide({ ...exp, approverId: 'x', actor: { id: 'x', role: 'EMPLOYEE' } }), { ok: false, reason: 'NOT_APPROVER' });
  });
});

describe('status after a decision', () => {
  it('makes manager decisions on employee receipts final', () => {
    assert.equal(decisionStatus('APPROVED', 'MANAGER', true), 'APPROVED');
    assert.equal(decisionStatus('REJECTED', 'MANAGER', true), 'REJECTED');
  });
  it('preserves finance review after the manager approves a receipt-free expense', () => {
    assert.equal(decisionStatus('APPROVED', 'MANAGER', false), 'PENDING_FINANCE_APPROVAL');
    assert.equal(decisionStatus('APPROVED', 'FINANCE', false), 'APPROVED');
  });
});
