import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, type Ctx, type TestUser } from './helpers';

const isoDaysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

// Valid 15-char GSTIN passing checksum (27AAPFU0939F1ZV)
const VALID_GSTIN = '27AAPFU0939F1ZV';

describe('reports, GST export, and audit log viewer (Phase 17)', () => {
  let t: Ctx;
  let fin: TestUser;
  let mgr: TestUser;
  let emp: TestUser;
  let empUnrelated: TestUser;
  let otherFin: TestUser;
  let travelAccId: string;
  let teamExpenseId: string;

  const from = isoDaysAgo(15);
  const to = isoDaysAgo(0);
  const expDay = isoDaysAgo(2);

  before(async () => {
    t = await startApp();
    [fin, mgr, emp, empUnrelated, otherFin] = await Promise.all(
      ['Fin', 'Mgr', 'Emp', 'EmpUnrelated', 'OtherFin'].map((n) => t.register(n)),
    );
    await t.createOrg(fin, 'Acme Reports Pvt Ltd');
    await t.addMember(fin, mgr, 'MANAGER');
    await t.addMember(fin, emp, 'EMPLOYEE', mgr.memberId);
    const mgr2 = await t.register('Mgr2');
    await t.addMember(fin, mgr2, 'MANAGER');
    await t.addMember(fin, empUnrelated, 'EMPLOYEE', mgr2.memberId);
    await t.createOrg(otherFin, 'Other Reports Org');

    const accRes = await t.call('POST', '/corp/accounts', fin.token, {
      code: '6100',
      name: 'Travel & Stay',
      description: 'Flights, cabs, and hotels',
    });
    assert.equal(accRes.status, 201, JSON.stringify(accRes.body));
    travelAccId = accRes.body.id;

    // Add a WARN policy above ₹1,000 so submitted expenses record a violation
    const polRes = await t.call('POST', '/corp/policies', fin.token, {
      name: 'Travel review note above ₹1,000',
      type: 'PER_EXPENSE_LIMIT',
      params: { maxAmountMinor: 100_000 },
      severity: 'WARN',
    });
    assert.equal(polRes.status, 201, JSON.stringify(polRes.body));

    // 1) emp (under mgr): ₹2,360 approved with GST (₹2,000 taxable + ₹180 CGST + ₹180 SGST)
    const e1 = await t.call('POST', '/corp/expenses', emp.token, {
      merchant: '=GST Airline, Ltd',
      expenseDate: expDay,
      amountMinor: 236_000,
      paymentMethod: 'CARD',
      glAccountId: travelAccId,
      businessPurpose: 'Client travel flight',
      supplierGstin: VALID_GSTIN,
      invoiceNumber: 'INV-2026-001',
      taxCgstMinor: 18_000,
      taxSgstMinor: 18_000,
      taxTotalMinor: 36_000,
      submit: true,
    });
    assert.equal(e1.status, 201, JSON.stringify(e1.body));
    teamExpenseId = e1.body.id;
    assert.equal(
      (await t.call('POST', `/corp/approvals/${e1.body.id}/decision`, mgr.token, { decision: 'APPROVED' })).status,
      200,
    );
    assert.equal((await t.call('POST', `/corp/approvals/${e1.body.id}/decision`, fin.token, { decision: 'APPROVED' })).body.status, 'APPROVED');
    // Mark e1 reimbursed so reimbursement breakdown has both reimbursed and pending
    assert.equal(
      (
        await t.call('POST', `/corp/reimbursements/${e1.body.id}/mark`, fin.token, {
          reimbursedAt: expDay,
          reference: 'UTR-REP-001',
        })
      ).status,
      200,
    );

    // 2) empUnrelated (NOT under mgr): ₹5,900 approved with IGST ₹900
    const e2 = await t.call('POST', '/corp/expenses', empUnrelated.token, {
      merchant: 'Interstate Hotel',
      expenseDate: expDay,
      amountMinor: 590_000,
      paymentMethod: 'UPI',
      businessPurpose: 'Conference hotel stay',
      supplierGstin: VALID_GSTIN,
      invoiceNumber: 'INV-2026-002',
      taxIgstMinor: 90_000,
      taxTotalMinor: 90_000,
      submit: true,
    });
    assert.equal(e2.status, 201);
    assert.equal((await t.call('POST', `/corp/approvals/${e2.body.id}/decision`, mgr2.token, { decision: 'APPROVED' })).body.status, 'PENDING_FINANCE_APPROVAL');
    assert.equal(
      (await t.call('POST', `/corp/approvals/${e2.body.id}/decision`, fin.token, { decision: 'APPROVED' })).status,
      200,
    );

    // 3) Other org expense (must never appear in Acme reports)
    const otherEmp = await t.register('OtherEmp');
    await t.addMember(otherFin, otherEmp, 'MANAGER');
    const eOther = await t.call('POST', '/corp/expenses', otherEmp.token, {
      merchant: 'Other Org Vendor',
      expenseDate: expDay,
      amountMinor: 999_000,
      paymentMethod: 'CASH',
      businessPurpose: 'External',
      submit: true,
    });
    assert.equal(eOther.status, 201);
    assert.equal(
      (await t.call('POST', `/corp/approvals/${eOther.body.id}/decision`, otherFin.token, { decision: 'APPROVED' }))
        .status,
      200,
    );
  });

  after(async () => t.close());

  it('enforces authentication (401) and role permissions (403) across reports and audit log', async () => {
    const qs = `from=${from}&to=${to}`;
    assert.equal((await t.call('GET', `/corp/reports/summary?${qs}`)).status, 401);
    assert.equal((await t.call('GET', '/corp/audit')).status, 401);

    // Employees cannot open reports or audit log
    for (const path of [
      `/corp/reports/summary?${qs}`,
      '/corp/reports/trend',
      `/corp/reports/by-account?${qs}`,
      `/corp/reports/by-employee?${qs}`,
      `/corp/reports/violations?${qs}`,
      `/corp/reports/gst?${qs}`,
      `/corp/reports/export?report=expenses&${qs}`,
      '/corp/audit',
    ]) {
      assert.equal((await t.call('GET', path, emp.token)).status, 403, `expected 403 for emp on ${path}`);
    }

    // Managers can read reports, but cannot read /corp/audit
    assert.equal((await t.call('GET', '/corp/audit', mgr.token)).status, 403);
  });

  it('validates required date ranges and enforces the 366-day maximum span', async () => {
    assert.equal((await t.call('GET', '/corp/reports/summary', fin.token)).status, 400);
    assert.equal(
      (await t.call('GET', `/corp/reports/summary?from=${to}&to=${from}`, fin.token)).status,
      400,
      'from > to rejected',
    );
    assert.equal(
      (await t.call('GET', '/corp/reports/summary?from=2024-01-01&to=2026-01-05', fin.token)).status,
      400,
      '> 366 days rejected',
    );
  });

  it('AC-29: scopes summary, trend, by-account, by-employee, violations, and GST to manager team vs finance all, isolated from other orgs', async () => {
    const qs = `from=${from}&to=${to}`;

    // Finance Admin sees both Acme expenses (236_000 + 590_000 = 826_000), never Other Org's 999_000
    const finSum = await t.call('GET', `/corp/reports/summary?${qs}`, fin.token);
    assert.equal(finSum.status, 200);
    assert.equal(finSum.body.approvedCount, 2);
    assert.equal(finSum.body.approvedAmountMinor, 826_000);
    assert.equal(finSum.body.reimbursement.reimbursedCount, 1);
    assert.equal(finSum.body.reimbursement.reimbursedAmountMinor, 236_000);
    assert.equal(finSum.body.reimbursement.pendingCount, 1);
    assert.equal(finSum.body.reimbursement.pendingAmountMinor, 590_000);
    assert.equal(finSum.body.violationCount, 2);

    // Manager sees ONLY their team's approved expense (emp: 236_000), NOT empUnrelated (590_000)
    const mgrSum = await t.call('GET', `/corp/reports/summary?${qs}`, mgr.token);
    assert.equal(mgrSum.status, 200);
    assert.equal(mgrSum.body.approvedCount, 1);
    assert.equal(mgrSum.body.approvedAmountMinor, 236_000);
    assert.equal(mgrSum.body.violationCount, 1);

    // By account
    const finAcc = await t.call('GET', `/corp/reports/by-account?${qs}`, fin.token);
    assert.equal(finAcc.status, 200);
    assert.equal(finAcc.body.totalAmountMinor, 826_000);
    assert.equal(finAcc.body.items.length, 2); // 6100 Travel & Stay + Uncategorised

    const mgrAcc = await t.call('GET', `/corp/reports/by-account?${qs}`, mgr.token);
    assert.equal(mgrAcc.status, 200);
    assert.equal(mgrAcc.body.totalAmountMinor, 236_000);
    assert.equal(mgrAcc.body.items.length, 1);
    assert.equal(mgrAcc.body.items[0].code, '6100');

    // By employee
    const mgrEmp = await t.call('GET', `/corp/reports/by-employee?${qs}`, mgr.token);
    assert.equal(mgrEmp.status, 200);
    assert.deepEqual(
      mgrEmp.body.items.map((x: any) => x.memberId),
      [emp.memberId],
    );

    // Violations
    const mgrViol = await t.call('GET', `/corp/reports/violations?${qs}`, mgr.token);
    assert.equal(mgrViol.status, 200);
    assert.equal(mgrViol.body.total, 1);

    // Trend
    const trend = await t.call('GET', '/corp/reports/trend?months=6', fin.token);
    assert.equal(trend.status, 200);
    assert.equal(trend.body.months.length, 6);
    const trendSum = trend.body.months.reduce((acc: number, m: any) => acc + m.approvedAmountMinor, 0);
    assert.equal(trendSum, 826_000);

    // GST math
    const finGst = await t.call('GET', `/corp/reports/gst?${qs}`, fin.token);
    assert.equal(finGst.status, 200);
    assert.equal(finGst.body.totals.approvedCount, 2);
    assert.equal(finGst.body.totals.withGstinCount, 2);
    assert.equal(finGst.body.totals.totalGrossMinor, 826_000);
    assert.equal(finGst.body.totals.totalCgstMinor, 18_000);
    assert.equal(finGst.body.totals.totalSgstMinor, 18_000);
    assert.equal(finGst.body.totals.totalIgstMinor, 90_000);
    assert.equal(finGst.body.totals.totalTaxMinor, 126_000);
    assert.equal(finGst.body.totals.totalTaxableMinor, 700_000);
  });

  it('exports formula-safe CSV scoped to role and records reports.exported in the audit log', async () => {
    const qs = `from=${from}&to=${to}`;

    // Manager GST export includes only emp's row, not empUnrelated's
    const mgrCsv = await t.call('GET', `/corp/reports/export?report=gst&${qs}`, mgr.token);
    assert.equal(mgrCsv.status, 200);
    assert.match(mgrCsv.headers.get('content-type') ?? '', /text\/csv/);
    assert.ok(mgrCsv.body.includes('INV-2026-001'));
    assert.ok(!mgrCsv.body.includes('INV-2026-002'), 'manager CSV excludes non-report employee');
    assert.ok(mgrCsv.body.includes('"\'=GST Airline, Ltd"'), 'CSV neutralises formula injection');

    // Finance full expenses export includes both Acme rows, never Other Org's
    const finCsv = await t.call('GET', `/corp/reports/export?report=expenses&${qs}`, fin.token);
    assert.equal(finCsv.status, 200);
    assert.ok(finCsv.body.includes('UTR-REP-001'));
    assert.ok(finCsv.body.includes('Interstate Hotel'));
    assert.ok(!finCsv.body.includes('Other Org Vendor'));
  });

  it('scopes department administration, assignment, reporting and CSV export', async () => {
    const path = '/corp/departments';
    const qs = `from=${from}&to=${to}`;
    const reportPath = `/corp/reports/by-department?${qs}`;
    assert.equal((await t.call('GET', reportPath, emp.token)).status, 403);
    assert.equal((await t.call('POST', path, mgr.token, { name: 'Travel' })).status, 403);
    const created = await t.call('POST', path, fin.token, { name: 'Travel', costCentre: 'T01' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.id;
    assert.equal((await t.call('POST', path, fin.token, { name: 'Travel' })).status, 409);
    assert.equal((await t.call('PATCH', `${path}/${id}`, otherFin.token, { name: 'Hidden' })).status, 404);
    assert.equal((await t.call('PATCH', `/corp/employees/${otherFin.memberId}`, otherFin.token, { departmentId: id })).status, 404);
    assert.equal((await t.call('PATCH', `${path}/${id}`, fin.token, { name: 'Client travel' })).status, 200);
    assert.equal((await t.call('PATCH', `/corp/employees/${emp.memberId}`, fin.token, { departmentId: id })).body.departmentId, id);
    const managerReport = await t.call('GET', reportPath, mgr.token);
    assert.equal(managerReport.status, 200);
    assert.deepEqual(managerReport.body.items, [
      { departmentId: id, name: 'Client travel', costCentre: 'T01', count: 1, amountMinor: 236_000 },
    ]);
    const financeReport = await t.call('GET', reportPath, fin.token);
    assert.equal(financeReport.body.totalAmountMinor, 826_000);
    assert.equal(financeReport.body.items.find((item: { departmentId: string | null }) => !item.departmentId)?.amountMinor, 590_000);
    const csv = await t.call('GET', `/corp/reports/export?report=by-department&${qs}`, mgr.token);
    assert.equal(csv.status, 200);
    assert.match(csv.body, /Client travel,T01,1,2360\.00/);
    assert.equal((await t.call('DELETE', `${path}/${id}`, fin.token)).status, 204);
    const unassigned = await t.call('GET', reportPath, mgr.token);
    assert.equal(unassigned.body.items[0].name, 'Unassigned');
  });

  it('requires an eligible reviewer and an audited reason to waive a policy violation', async () => {
    const detailPath = `/corp/expenses/${teamExpenseId}`;
    const detail = await t.call('GET', detailPath, mgr.token);
    assert.equal(detail.body.canWaiveViolations, true);
    const v = detail.body.policyCheck.violations.find((item: { severity: string }) => item.severity === 'WARN');
    assert.ok(v?.id);
    const path = `/corp/violations/${v.id}/waive`;
    const reason = 'Finance confirmed the travel exception';
    assert.equal((await t.call('POST', path, emp.token, { reason })).status, 403);
    assert.equal((await t.call('POST', path, otherFin.token, { reason })).status, 404);
    assert.equal((await t.call('POST', path, mgr.token, { reason: '   ' })).status, 400);
    const own = await t.call('POST', '/corp/expenses', mgr.token, {
      merchant: 'Manager train ticket',
      expenseDate: expDay,
      amountMinor: 120_000,
      paymentMethod: 'CARD',
      businessPurpose: 'Client visit',
      submit: true,
    });
    assert.equal(own.status, 201);
    const ownDetail = await t.call('GET', `/corp/expenses/${own.body.id}`, mgr.token);
    assert.equal(ownDetail.body.canWaiveViolations, false);
    const ownViolation = ownDetail.body.policyCheck.violations[0];
    assert.ok(ownViolation?.id);
    assert.equal((await t.call('POST', `/corp/violations/${ownViolation.id}/waive`, mgr.token, { reason })).status, 403);
    // A historical blocking row can exist even though today's submission flow prevents it.
    const { id: oldId, createdAt, ...snapshot } = await t.prisma.policyViolation.findUnique({ where: { id: v.id } });
    const blocked = await t.prisma.policyViolation.create({ data: { ...snapshot, severity: 'BLOCK' } });
    assert.equal((await t.call('POST', `/corp/violations/${blocked.id}/waive`, fin.token, { reason })).status, 409);
    const attempts = await Promise.all([mgr, fin].map((actor) => t.call('POST', path, actor.token, { reason })));
    assert.deepEqual(attempts.map((attempt) => attempt.status).sort(), [200, 409]);
    const updated = await t.call('GET', detailPath, emp.token);
    assert.equal(updated.body.status, 'APPROVED');
    assert.equal(updated.body.canWaiveViolations, false);
    const waived = updated.body.policyCheck.violations.find((item: { id: string }) => item.id === v.id);
    assert.ok(waived.waivedAt);
    assert.equal(waived.waiverReason, reason);
    assert.ok(updated.body.timeline.some((entry: { action: string; after: { reason?: string } | null }) =>
      entry.action === 'expense.violation_waived' && entry.after?.reason === reason));
  });

  it('serves read-only paginated /corp/audit with filters and passes hash-chain verification', async () => {
    const allAudit = await t.call('GET', '/corp/audit?limit=50', fin.token);
    assert.equal(allAudit.status, 200);
    assert.ok(allAudit.body.total >= 5);
    assert.ok(allAudit.body.items.every((x: any) => x.hashed === true));

    // Filter by entityType=Report and action=exported
    const reportExports = await t.call('GET', '/corp/audit?entityType=Report&action=exported', fin.token);
    assert.equal(reportExports.status, 200);
    assert.equal(reportExports.body.total, 3);
    assert.ok(reportExports.body.items.every((row: { action: string }) => row.action === 'reports.exported'));
    assert.ok(reportExports.body.items.some((row: { actor: { name: string } }) => row.actor.name === 'Fin'));

    // Verify hash chain remains intact across all new audit actions
    const verify = await t.call('GET', '/corp/audit/verify', fin.token);
    assert.equal(verify.status, 200);
    assert.equal(verify.body.ok, true);
    assert.deepEqual(verify.body.problems, []);
  });
});
