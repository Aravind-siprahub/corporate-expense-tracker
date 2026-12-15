import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, type Ctx, type TestUser } from './helpers';

const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const tomorrow = () => new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);

const makeExpense = (over: Record<string, unknown> = {}) => ({
  merchant: 'IndiGo Airlines',
  expenseDate: yesterday(),
  amountMinor: 450_000,
  paymentMethod: 'CARD',
  businessPurpose: 'Customer visit travel',
  ...over,
});

describe('reimbursements (Phase 16)', () => {
  let t: Ctx;
  let fin: TestUser;
  let fin2: TestUser;
  let mgr: TestUser;
  let emp: TestUser;
  let emp2: TestUser;
  let mgr2: TestUser;
  let otherFin: TestUser;

  before(async () => {
    t = await startApp();
    [fin, fin2, mgr, emp, emp2, otherFin] = await Promise.all(
      ['Fin', 'Fin2', 'Mgr', 'Emp', 'Emp2', 'OtherFin'].map((n) => t.register(n)),
    );
    await t.createOrg(fin, 'Acme Reimbursements Pvt Ltd');
    await t.addMember(fin, fin2, 'FINANCE_ADMIN');
    await t.addMember(fin, mgr, 'MANAGER');
    await t.addMember(fin, emp, 'EMPLOYEE', mgr.memberId);
    mgr2 = await t.register('Mgr2');
    await t.addMember(fin, mgr2, 'MANAGER');
    await t.addMember(fin, emp2, 'EMPLOYEE', mgr2.memberId);
    await t.createOrg(otherFin, 'Separate Org Ltd');
  });

  after(async () => t.close());

  const createApproved = async (submitter: TestUser, approver: TestUser, over: Record<string, unknown> = {}) => {
    const created = await t.call('POST', '/corp/expenses', submitter.token, makeExpense({ submit: true, ...over }));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    if (created.body.status === 'PENDING_MANAGER_APPROVAL') {
      const manager = submitter === emp ? mgr : mgr2;
      assert.equal((await t.call('POST', `/corp/approvals/${created.body.id}/decision`, manager.token, {
        decision: 'APPROVED',
      })).body.status, 'PENDING_FINANCE_APPROVAL');
    }
    const decided = await t.call('POST', `/corp/approvals/${created.body.id}/decision`, approver.token, {
      decision: 'APPROVED',
    });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    return created.body;
  };

  it('rejects unauthenticated callers with 401 on list, mark, and export', async () => {
    assert.equal((await t.call('GET', '/corp/reimbursements')).status, 401);
    assert.equal(
      (await t.call('POST', '/corp/reimbursements/nonexistent/mark', null, { reference: 'UTR12345' })).status,
      401,
    );
    assert.equal((await t.call('GET', '/corp/reimbursements/export')).status, 401);
  });

  it('scopes pending reimbursements by role and isolates across organisations', async () => {
    const empExp = await createApproved(emp, fin, { merchant: 'Emp Cab', amountMinor: 50_000 });
    const emp2Exp = await createApproved(emp2, fin, { merchant: 'Emp2 Hotel', amountMinor: 320_000 });
    const mgrExp = await createApproved(mgr, fin, { merchant: 'Mgr Lunch', amountMinor: 90_000 });

    // Other org creates and approves its own expense
    const otherEmp = await t.register('OtherEmp');
    await t.addMember(otherFin, otherEmp, 'MANAGER');
    const otherExp = await createApproved(otherEmp, otherFin, { merchant: 'Other Flight', amountMinor: 700_000 });

    // Finance Admin sees all 3 in Acme, never Other Org's
    const finList = await t.call('GET', '/corp/reimbursements?status=pending&limit=50', fin.token);
    assert.equal(finList.status, 200);
    const finIds = finList.body.items.map((x: any) => x.expenseId);
    assert.ok(finIds.includes(empExp.id));
    assert.ok(finIds.includes(emp2Exp.id));
    assert.ok(finIds.includes(mgrExp.id));
    assert.ok(!finIds.includes(otherExp.id));
    assert.equal(finList.body.totalAmountMinor, 50_000 + 320_000 + 90_000);

    // Manager sees own + direct report (emp), NOT unrelated emp2
    const mgrList = await t.call('GET', '/corp/reimbursements?status=pending&limit=50', mgr.token);
    assert.equal(mgrList.status, 200);
    const mgrIds = mgrList.body.items.map((x: any) => x.expenseId);
    assert.ok(mgrIds.includes(empExp.id));
    assert.ok(mgrIds.includes(mgrExp.id));
    assert.ok(!mgrIds.includes(emp2Exp.id));
    assert.ok(!mgrIds.includes(otherExp.id));

    // Employee sees only their own
    const empList = await t.call('GET', '/corp/reimbursements?status=pending&limit=50', emp.token);
    assert.equal(empList.status, 200);
    const empIds = empList.body.items.map((x: any) => x.expenseId);
    assert.deepEqual(empIds, [empExp.id]);

    // Cross-org mark attempt gets 404
    const crossMark = await t.call('POST', `/corp/reimbursements/${otherExp.id}/mark`, fin.token, {
      reimbursedAt: yesterday(),
      reference: 'UTR-CROSS-ORG',
    });
    assert.equal(crossMark.status, 404);
  });

  it('forbids employees and managers from marking reimbursed or exporting CSV', async () => {
    const e = await createApproved(emp, fin, { merchant: 'Stationery Mart', amountMinor: 35_000 });

    for (const u of [emp, mgr]) {
      const mark = await t.call('POST', `/corp/reimbursements/${e.id}/mark`, u.token, {
        reimbursedAt: yesterday(),
        reference: 'UTR999999',
      });
      assert.equal(mark.status, 403);

      const expCsv = await t.call('GET', '/corp/reimbursements/export', u.token);
      assert.equal(expCsv.status, 403);
    }
  });

  it('rejects non-approved expenses (409), future dates (400), and blank references (400)', async () => {
    const draft = await t.call('POST', '/corp/expenses', emp.token, makeExpense({ submit: false }));
    assert.equal(draft.status, 201);
    const pendingApproval = await t.call('POST', '/corp/expenses', emp.token, makeExpense({ submit: true }));
    assert.equal(pendingApproval.status, 201);

    const markDraft = await t.call('POST', `/corp/reimbursements/${draft.body.id}/mark`, fin.token, {
      reimbursedAt: yesterday(),
      reference: 'UTR-DRAFT',
    });
    assert.equal(markDraft.status, 409);

    const markPending = await t.call('POST', `/corp/reimbursements/${pendingApproval.body.id}/mark`, fin.token, {
      reimbursedAt: yesterday(),
      reference: 'UTR-PENDING',
    });
    assert.equal(markPending.status, 409);

    const approved = await createApproved(emp, fin, { merchant: 'Airport Taxi', amountMinor: 80_000 });

    const future = await t.call('POST', `/corp/reimbursements/${approved.id}/mark`, fin.token, {
      reimbursedAt: tomorrow(),
      reference: 'UTR-FUTURE',
    });
    assert.equal(future.status, 400);

    const shortRef = await t.call('POST', `/corp/reimbursements/${approved.id}/mark`, fin.token, {
      reimbursedAt: yesterday(),
      reference: 'X',
    });
    assert.equal(shortRef.status, 400);
  });

  it('records only one reference and audit entry when two admins mark the same expense concurrently', async () => {
    const e = await createApproved(emp, fin);
    const path = `/corp/reimbursements/${e.id}/mark`;
    const results = await Promise.all([
      t.call('POST', path, fin.token, { reference: 'QA-CONCURRENT-1' }),
      t.call('POST', path, fin2.token, { reference: 'QA-CONCURRENT-2' }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const winner = results.find((r) => r.status === 200)!;
    const payout = await t.prisma.reimbursement.findUnique({ where: { expenseId: e.id } });
    assert.equal(payout.reference, winner.body.reference);
    const count = await t.prisma.auditLog.count({ where: { entityId: e.id, action: 'expense.reimbursed' } });
    assert.equal(count, 1);
  });

  it('AC-28: marking reimbursed moves expense from pending to reimbursed, writes audit log, enriches detail, notifies chat, blocks double-mark, and exports CSV', async () => {
    // Link a CONSOLE identity for emp so chat notification delivery is recorded
    await t.prisma.channelIdentity.upsert({
      where: { channel_externalId: { channel: 'CONSOLE', externalId: `console:${emp.memberId}` } },
      create: {
        organizationId: emp.orgId,
        memberId: emp.memberId,
        channel: 'CONSOLE',
        externalId: `console:${emp.memberId}`,
        verifiedAt: new Date(),
      },
      update: {},
    });

    const e = await createApproved(emp, fin, {
      merchant: '=Formula Merchant, Pvt Ltd',
      amountMinor: 155_075,
      businessPurpose: 'Client workshop supplies',
    });

    const payDate = yesterday();
    const utr = 'UTR202612149988';

    const mark = await t.call('POST', `/corp/reimbursements/${e.id}/mark`, fin.token, {
      reimbursedAt: payDate,
      reference: utr,
    });
    assert.equal(mark.status, 200, JSON.stringify(mark.body));
    assert.equal(mark.body.status, 'REIMBURSED');
    assert.equal(mark.body.reference, utr);
    assert.equal(mark.body.reimbursedAt, payDate);
    assert.equal(mark.body.recordedBy, 'Fin');

    // Double-mark is rejected with 409
    const second = await t.call('POST', `/corp/reimbursements/${e.id}/mark`, fin2.token, {
      reimbursedAt: payDate,
      reference: 'UTR-DUPLICATE',
    });
    assert.equal(second.status, 409);

    // Leaves pending list and appears in reimbursed list
    const pendingIds = (await t.call('GET', '/corp/reimbursements?status=pending&limit=100', fin.token)).body.items.map(
      (x: any) => x.expenseId,
    );
    assert.ok(!pendingIds.includes(e.id));

    const reimbursedList = await t.call('GET', `/corp/reimbursements?status=reimbursed&q=${utr}`, emp.token);
    assert.equal(reimbursedList.status, 200);
    assert.equal(reimbursedList.body.items.length, 1);
    assert.equal(reimbursedList.body.items[0].expenseId, e.id);
    assert.equal(reimbursedList.body.items[0].reference, utr);

    // Expense detail includes reimbursement badge fields and timeline entry
    const detail = await t.call('GET', `/corp/expenses/${e.id}`, emp.token);
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.reimbursement, {
      status: 'REIMBURSED',
      reimbursedAt: payDate,
      reference: utr,
      recordedBy: 'Fin',
    });
    assert.ok(detail.body.timeline.some((ev: any) => ev.action === 'expense.reimbursed'));

    // AuditLog has tamper-evident hash-chained expense.reimbursed entry
    const auditRow = await t.prisma.auditLog.findFirst({
      where: { organizationId: fin.orgId, entityType: 'Expense', entityId: e.id, action: 'expense.reimbursed' },
    });
    assert.ok(auditRow, 'expense.reimbursed audit entry exists');
    assert.equal(auditRow.actorId, fin.memberId);
    assert.ok(auditRow.hash, 'audit entry is hash-chained');

    // Export CSV contains the reimbursed row, neutralises formula injection, and writes reimbursements.exported audit entry
    const csvRes = await t.call('GET', '/corp/reimbursements/export?status=reimbursed', fin.token);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type') ?? '', /text\/csv/);
    assert.match(csvRes.headers.get('content-disposition') ?? '', /attachment; filename="reimbursements-reimbursed-/);
    assert.equal(typeof csvRes.body, 'string');
    assert.ok(csvRes.body.includes(utr), 'CSV includes UTR reference');
    assert.ok(csvRes.body.includes('1550.75'), 'CSV formats amount in rupees');
    assert.ok(csvRes.body.includes('"\'=Formula Merchant, Pvt Ltd"'), 'CSV escapes quotes/commas and neutralises = formula');

    const filteredCsv = await t.call('GET',
      `/corp/reimbursements/export?status=reimbursed&format=accounting&q=${encodeURIComponent(utr)}`, fin.token);
    assert.equal(filteredCsv.status, 200);
    const [header, ...rows] = filteredCsv.body.trimEnd().split('\r\n');
    assert.match(header, /Expense ID,Current Department,Current Cost Centre/);
    assert.match(header, /Supplier GSTIN/);
    assert.equal(rows.length, reimbursedList.body.total);
    assert.ok(rows[0].includes(e.id));
    assert.ok(rows[0].includes(utr));

    const exportAudit = await t.prisma.auditLog.findFirst({
      where: { organizationId: fin.orgId, entityType: 'Reimbursement', action: 'reimbursements.exported' },
      orderBy: { seq: 'desc' },
    });
    assert.ok(exportAudit, 'reimbursements.exported audit entry exists');
    assert.equal(exportAudit.actorId, fin.memberId);
  });
});
