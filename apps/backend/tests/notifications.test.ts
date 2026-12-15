import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, type Ctx, type TestUser } from './helpers';
import { createApprovalReminders } from '../src/notifications';

describe('mobile notifications', () => {
  let t: Ctx;
  let finance: TestUser;
  let manager: TestUser;
  let employee: TestUser;
  let otherFinance: TestUser;
  const path = '/corp/notifications';
  const expenseDate = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);

  before(async () => {
    t = await startApp();
    [finance, manager, employee, otherFinance] = await Promise.all(
      ['Finance', 'Manager', 'Employee', 'Other finance'].map((name) => t.register(name)),
    );
    await t.createOrg(finance, 'Notifications test');
    await t.addMember(finance, manager, 'MANAGER');
    await t.addMember(finance, employee, 'EMPLOYEE', manager.memberId);
    await t.createOrg(otherFinance, 'Other notifications test');
  });

  after(async () => t?.close());

  it('delivers scoped alerts and deduplicates overdue reminders', async () => {
    const submit = async () => {
      const result = await t.call('POST', '/corp/expenses', employee.token, {
        merchant: 'Train tickets',
        amountMinor: 50_000,
        expenseDate,
        paymentMethod: 'CARD',
        businessPurpose: 'Client visit',
        submit: true,
      });
      assert.equal(result.status, 201, JSON.stringify(result.body));
      return result.body.id as string;
    };

    const id = await submit();
    assert.equal((await t.call('GET', path)).status, 401);
    const routed = await t.call('GET', path, manager.token);
    assert.equal(routed.status, 200);
    assert.equal(routed.body.unreadCount, 1);
    assert.equal(routed.body.items[0].type, 'ROUTED');
    assert.equal(routed.body.items[0].expenseId, id);
    const read = `${path}/${routed.body.items[0].id}/read`;
    for (const user of [finance, employee, otherFinance]) {
      assert.equal((await t.call('GET', path, user.token)).body.unreadCount, 0);
      assert.equal((await t.call('POST', read, user.token)).status, 404);
    }
    assert.equal((await t.call('POST', read, manager.token)).status, 200);
    assert.equal((await t.call('POST', read, manager.token)).status, 200);

    const cutoff = new Date(Date.now() - 3 * 86_400_000);
    await t.prisma.expense.update({
      where: { id },
      data: { submittedAt: new Date(cutoff.getTime() - 86_400_000) },
    });
    assert.ok(manager.orgId);
    await Promise.all([
      createApprovalReminders(cutoff, manager.orgId),
      createApprovalReminders(cutoff, manager.orgId),
    ]);
    const reminded = await t.call('GET', `${path}?limit=1`, manager.token);
    assert.equal(reminded.body.hasMore, true);
    assert.equal(reminded.body.unreadCount, 1);
    assert.equal(reminded.body.items[0].type, 'APPROVAL_REMINDER');

    for (const decision of ['APPROVED', 'REJECTED', 'NEEDS_CLARIFICATION']) {
      const expenseId = decision === 'APPROVED' ? id : await submit();
      const result = await t.call('POST', `/corp/approvals/${expenseId}/decision`, manager.token, {
        decision,
        comment: 'Please check the supporting information.',
      });
      assert.equal(result.status, 200, JSON.stringify(result.body));
    }
    const financeInbox = await t.call('GET', path, finance.token);
    assert.ok(financeInbox.body.items.some((item: { type: string; expenseId: string }) =>
      item.type === 'FINANCE_REVIEW' && item.expenseId === id));
    assert.equal((await t.call('POST', `/corp/approvals/${id}/decision`, finance.token, { decision: 'APPROVED' })).body.status, 'APPROVED');
    const payout = await t.call('POST', `/corp/reimbursements/${id}/mark`, finance.token, {
      reimbursedAt: expenseDate,
      reference: 'UTR-NOTIFICATION-01',
    });
    assert.equal(payout.status, 200, JSON.stringify(payout.body));
    const inbox = await t.call('GET', path, employee.token);
    assert.equal(inbox.body.unreadCount, 5);
    assert.deepEqual(inbox.body.items.map((item: { type: string }) => item.type).sort(), [
      'APPROVED', 'MANAGER_APPROVED', 'NEEDS_CLARIFICATION', 'REIMBURSED', 'REJECTED',
    ]);
    assert.equal((await t.call('POST', `${path}/read-all`, employee.token)).status, 200);
    assert.equal((await t.call('GET', path, employee.token)).body.unreadCount, 0);
    assert.ok((await t.call('GET', path, manager.token)).body.unreadCount > 0);
  });
});
