import { Router, type Request } from 'express';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import {
  ReportExportQuerySchema,
  ReportRangeQuerySchema,
  ReportTrendQuerySchema,
  type ReportKind,
} from '@repo/validators';
import { parse, requireOrg, requireRole, wrap } from '../../lib';
import { audit, clientIp } from '../../audit';
import { visibleMemberIds } from '../../rbac';
import { dayString, toDate, todayIn } from '../../expenseService';
import { expenseRef } from '../../pipeline/interactive';
import { PENDING_STATUSES } from '../../expenseState';

export const reports = Router();

async function departmentBreakdown(base: Prisma.ExpenseWhereInput, orgId: string) {
  const totals = await prisma.expense.groupBy({
    by: ['submitterId'],
    where: { ...base, status: 'APPROVED' },
    _count: { _all: true },
    _sum: { amountMinor: true },
  });
  const members = await prisma.orgMember.findMany({
    where: { organizationId: orgId, id: { in: totals.map((row) => row.submitterId) } },
    select: { id: true, department: { select: { id: true, name: true, costCentre: true, organizationId: true } } },
  });
  const departments = new Map(members.map((member) => [member.id, member.department]));
  const groups = new Map<string | null, {
    departmentId: string | null; name: string; costCentre: string | null; count: number; amountMinor: number;
  }>();
  for (const row of totals) {
    const assigned = departments.get(row.submitterId);
    const department = assigned?.organizationId === orgId ? assigned : null;
    const id = department?.id ?? null;
    const group = groups.get(id) ?? {
      departmentId: id, name: department?.name ?? 'Unassigned', costCentre: department?.costCentre ?? null,
      count: 0, amountMinor: 0,
    };
    group.count += row._count._all;
    group.amountMinor += row._sum.amountMinor ?? 0;
    groups.set(id, group);
  }
  return [...groups.values()].sort((a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name));
}

reports.get('/corp/reports/by-department', requireOrg, requireRole('MANAGER', 'FINANCE_ADMIN'), wrap(async (req, res) => {
  const { from, to } = parse<{ from: string; to: string }>(ReportRangeQuerySchema, req.query);
  const items = await departmentBreakdown(await scopedBaseWhere(req, from, to), req.ctx.orgId!);
  res.json({ from, to, totalAmountMinor: items.reduce((total, item) => total + item.amountMinor, 0), items });
}));

/** Escape a CSV cell and neutralise spreadsheet formula injection (=, +, -, @, tab, CR). */
function csvCell(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return '';
  let s = String(val);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

const rupeesFixed = (minor: number) => (minor / 100).toFixed(2);

function resolvedTax(e: {
  taxCgstMinor: number | null;
  taxSgstMinor: number | null;
  taxIgstMinor: number | null;
  taxTotalMinor: number | null;
  amountMinor: number;
}) {
  const cgst = e.taxCgstMinor ?? 0;
  const sgst = e.taxSgstMinor ?? 0;
  const igst = e.taxIgstMinor ?? 0;
  const totalTax = e.taxTotalMinor ?? cgst + sgst + igst;
  const taxable = Math.max(0, e.amountMinor - totalTax);
  return { cgst, sgst, igst, totalTax, taxable };
}

async function scopedBaseWhere(req: Request, from: string, to: string): Promise<Prisma.ExpenseWhereInput> {
  const ids = await visibleMemberIds(req.ctx);
  return {
    organizationId: req.ctx.orgId,
    ...(ids ? { submitterId: { in: ids } } : {}),
    expenseDate: { gte: toDate(from), lte: toDate(to) },
  };
}

// ── Summary: spend, status breakdown, reimbursement totals, violation count ──
reports.get(
  '/corp/reports/summary',
  requireOrg,
  requireRole('MANAGER', 'FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const q = parse<{ from: string; to: string }>(ReportRangeQuerySchema, req.query);
    const base = await scopedBaseWhere(req, q.from, q.to);

    const [grouped, approvedWithReimb, violationCount] = await Promise.all([
      prisma.expense.groupBy({
        by: ['status'],
        where: base,
        _count: { _all: true },
        _sum: { amountMinor: true },
      }),
      prisma.expense.findMany({
        where: { ...base, status: 'APPROVED' },
        select: {
          amountMinor: true,
          reimbursement: { select: { status: true } },
        },
      }),
      prisma.policyViolation.count({
        where: {
          organizationId: req.ctx.orgId,
          expense: { ...base, status: { notIn: ['DRAFT', 'NEEDS_CONFIRMATION'] } },
        },
      }),
    ]);

    const byStatus = new Map(
      grouped.map((g) => [g.status, { count: g._count._all, amountMinor: g._sum.amountMinor ?? 0 }]),
    );

    let reimbPendingCount = 0;
    let reimbPendingMinor = 0;
    let reimbDoneCount = 0;
    let reimbDoneMinor = 0;
    for (const e of approvedWithReimb) {
      if (e.reimbursement?.status === 'REIMBURSED') {
        reimbDoneCount++;
        reimbDoneMinor += e.amountMinor;
      } else {
        reimbPendingCount++;
        reimbPendingMinor += e.amountMinor;
      }
    }

    res.json({
      from: q.from,
      to: q.to,
      approvedCount: byStatus.get('APPROVED')?.count ?? 0,
      approvedAmountMinor: byStatus.get('APPROVED')?.amountMinor ?? 0,
      pendingApprovalCount: PENDING_STATUSES.reduce((sum, status) => sum + (byStatus.get(status)?.count ?? 0), 0),
      pendingApprovalAmountMinor: PENDING_STATUSES.reduce((sum, status) => sum + (byStatus.get(status)?.amountMinor ?? 0), 0),
      rejectedCount: byStatus.get('REJECTED')?.count ?? 0,
      rejectedAmountMinor: byStatus.get('REJECTED')?.amountMinor ?? 0,
      needsClarificationCount: byStatus.get('NEEDS_CLARIFICATION')?.count ?? 0,
      reimbursement: {
        pendingCount: reimbPendingCount,
        pendingAmountMinor: reimbPendingMinor,
        reimbursedCount: reimbDoneCount,
        reimbursedAmountMinor: reimbDoneMinor,
      },
      violationCount,
    });
  }),
);

// ── Monthly spend trend (last N calendar months in the org's timezone) ──────
reports.get(
  '/corp/reports/trend',
  requireOrg,
  requireRole('MANAGER', 'FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const q = parse<{ months: number }>(ReportTrendQuerySchema, req.query);
    const orgId = req.ctx.orgId!;
    const [org, ids] = await Promise.all([
      prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { timezone: true } }),
      visibleMemberIds(req.ctx),
    ]);

    const currentYm = todayIn(org.timezone).slice(0, 7);
    const [cy, cm] = currentYm.split('-').map(Number);

    const monthKeys: string[] = [];
    for (let i = q.months - 1; i >= 0; i--) {
      const d = new Date(Date.UTC(cy, cm - 1 - i, 1));
      monthKeys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    }

    const startDate = toDate(`${monthKeys[0]}-01`);
    const endExclusive = new Date(Date.UTC(cy, cm, 1));

    const rows = await prisma.expense.findMany({
      where: {
        organizationId: orgId,
        ...(ids ? { submitterId: { in: ids } } : {}),
        status: { notIn: ['DRAFT', 'NEEDS_CONFIRMATION', 'WITHDRAWN'] },
        expenseDate: { gte: startDate, lt: endExclusive },
      },
      select: { expenseDate: true, amountMinor: true, status: true },
    });

    const buckets = new Map(
      monthKeys.map((m) => [m, { month: m, approvedAmountMinor: 0, approvedCount: 0, submittedCount: 0 }]),
    );
    for (const r of rows) {
      const ym = dayString(r.expenseDate).slice(0, 7);
      const b = buckets.get(ym);
      if (!b) continue;
      b.submittedCount++;
      if (r.status === 'APPROVED') {
        b.approvedCount++;
        b.approvedAmountMinor += r.amountMinor;
      }
    }

    res.json({ months: monthKeys.map((k) => buckets.get(k)!) });
  }),
);

// ── Approved spend by Chart of Accounts ─────────────────────────────────────
reports.get(
  '/corp/reports/by-account',
  requireOrg,
  requireRole('MANAGER', 'FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const q = parse<{ from: string; to: string }>(ReportRangeQuerySchema, req.query);
    const base = await scopedBaseWhere(req, q.from, q.to);

    const rows = await prisma.expense.findMany({
      where: { ...base, status: 'APPROVED' },
      select: {
        amountMinor: true,
        glAccountId: true,
        glAccount: { select: { id: true, code: true, name: true } },
      },
    });

    const map = new Map<
      string,
      { glAccountId: string | null; code: string | null; name: string; count: number; amountMinor: number }
    >();
    let totalAmountMinor = 0;

    for (const r of rows) {
      const key = r.glAccountId ?? '__uncategorised__';
      const cur = map.get(key) ?? {
        glAccountId: r.glAccount?.id ?? null,
        code: r.glAccount?.code ?? null,
        name: r.glAccount?.name ?? 'Uncategorised',
        count: 0,
        amountMinor: 0,
      };
      cur.count++;
      cur.amountMinor += r.amountMinor;
      totalAmountMinor += r.amountMinor;
      map.set(key, cur);
    }

    const items = [...map.values()].sort((a, b) => b.amountMinor - a.amountMinor);
    res.json({ from: q.from, to: q.to, totalAmountMinor, items });
  }),
);

// ── Approved spend by employee ──────────────────────────────────────────────
reports.get(
  '/corp/reports/by-employee',
  requireOrg,
  requireRole('MANAGER', 'FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const q = parse<{ from: string; to: string }>(ReportRangeQuerySchema, req.query);
    const base = await scopedBaseWhere(req, q.from, q.to);

    const rows = await prisma.expense.findMany({
      where: { ...base, status: 'APPROVED' },
      select: {
        amountMinor: true,
        submitterId: true,
        submitter: {
          select: {
            id: true,
            employeeCode: true,
            user: { select: { name: true, email: true } },
          },
        },
      },
    });

    const map = new Map<
      string,
      {
        memberId: string;
        name: string;
        email: string;
        employeeCode: string | null;
        count: number;
        amountMinor: number;
      }
    >();
    let totalAmountMinor = 0;

    for (const r of rows) {
      const cur = map.get(r.submitterId) ?? {
        memberId: r.submitter.id,
        name: r.submitter.user.name,
        email: r.submitter.user.email,
        employeeCode: r.submitter.employeeCode,
        count: 0,
        amountMinor: 0,
      };
      cur.count++;
      cur.amountMinor += r.amountMinor;
      totalAmountMinor += r.amountMinor;
      map.set(r.submitterId, cur);
    }

    const items = [...map.values()].sort((a, b) => b.amountMinor - a.amountMinor);
    res.json({ from: q.from, to: q.to, totalAmountMinor, items });
  }),
);

// ── Policy violations report ────────────────────────────────────────────────
reports.get(
  '/corp/reports/violations',
  requireOrg,
  requireRole('MANAGER', 'FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const q = parse<{ from: string; to: string }>(ReportRangeQuerySchema, req.query);
    const base = await scopedBaseWhere(req, q.from, q.to);

    const rows = await prisma.policyViolation.findMany({
      where: {
        organizationId: req.ctx.orgId,
        expense: { ...base, status: { notIn: ['DRAFT', 'NEEDS_CONFIRMATION'] } },
      },
      include: {
        expense: {
          select: {
            id: true,
            merchant: true,
            expenseDate: true,
            amountMinor: true,
            status: true,
            submitter: { select: { user: { select: { name: true } } } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const ruleMap = new Map<
      string,
      { policyId: string; policyName: string; severity: 'WARN' | 'REQUIRE_REVIEW' | 'BLOCK'; count: number }
    >();
    for (const v of rows) {
      const key = `${v.policyId}:${v.severity}`;
      const cur = ruleMap.get(key) ?? {
        policyId: v.policyId,
        policyName: v.policyName,
        severity: v.severity,
        count: 0,
      };
      cur.count++;
      ruleMap.set(key, cur);
    }

    res.json({
      from: q.from,
      to: q.to,
      total: rows.length,
      byRule: [...ruleMap.values()].sort((a, b) => b.count - a.count),
      recent: rows.slice(0, 50).map((v) => ({
        id: v.id,
        expenseId: v.expense.id,
        expenseReference: expenseRef(v.expense.id),
        expenseDate: dayString(v.expense.expenseDate),
        merchant: v.expense.merchant,
        submitterName: v.expense.submitter.user.name,
        amountMinor: v.expense.amountMinor,
        expenseStatus: v.expense.status,
        policyName: v.policyName,
        policyVersion: v.policyVersion,
        severity: v.severity,
        message: v.message,
      })),
    });
  }),
);

// ── GST input-tax report on approved expenses ───────────────────────────────
reports.get(
  '/corp/reports/gst',
  requireOrg,
  requireRole('MANAGER', 'FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const q = parse<{ from: string; to: string }>(ReportRangeQuerySchema, req.query);
    const base = await scopedBaseWhere(req, q.from, q.to);

    const rows = await prisma.expense.findMany({
      where: { ...base, status: 'APPROVED' },
      include: {
        submitter: { select: { user: { select: { name: true } } } },
        glAccount: { select: { code: true, name: true } },
      },
      orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }],
    });

    let totalGrossMinor = 0;
    let totalTaxableMinor = 0;
    let totalCgstMinor = 0;
    let totalSgstMinor = 0;
    let totalIgstMinor = 0;
    let totalTaxMinor = 0;
    let withGstinCount = 0;

    const items = rows.map((e) => {
      const t = resolvedTax(e);
      totalGrossMinor += e.amountMinor;
      totalTaxableMinor += t.taxable;
      totalCgstMinor += t.cgst;
      totalSgstMinor += t.sgst;
      totalIgstMinor += t.igst;
      totalTaxMinor += t.totalTax;
      if (e.supplierGstin) withGstinCount++;

      return {
        expenseId: e.id,
        expenseReference: expenseRef(e.id),
        expenseDate: dayString(e.expenseDate),
        merchant: e.merchant,
        submitterName: e.submitter.user.name,
        supplierGstin: e.supplierGstin,
        invoiceNumber: e.invoiceNumber,
        accountCode: e.glAccount?.code ?? null,
        accountName: e.glAccount?.name ?? null,
        grossMinor: e.amountMinor,
        taxableMinor: t.taxable,
        cgstMinor: t.cgst,
        sgstMinor: t.sgst,
        igstMinor: t.igst,
        totalTaxMinor: t.totalTax,
        currency: e.currency,
      };
    });

    res.json({
      from: q.from,
      to: q.to,
      totals: {
        approvedCount: rows.length,
        withGstinCount,
        totalGrossMinor,
        totalTaxableMinor,
        totalCgstMinor,
        totalSgstMinor,
        totalIgstMinor,
        totalTaxMinor,
      },
      items,
    });
  }),
);

// ── Audited CSV export (Managers export their team; Finance exports all) ─────
reports.get(
  '/corp/reports/export',
  requireOrg,
  requireRole('MANAGER', 'FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const orgId = req.ctx.orgId!;
    const q = parse<{ report: ReportKind; from: string; to: string }>(ReportExportQuerySchema, req.query);
    const base = await scopedBaseWhere(req, q.from, q.to);

    const lines: string[] = [];
    let rowCount = 0;

    if (q.report === 'gst') {
      const rows = await prisma.expense.findMany({
        where: { ...base, status: 'APPROVED' },
        include: {
          submitter: { select: { user: { select: { name: true, email: true } } } },
          glAccount: { select: { code: true, name: true } },
        },
        orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }],
      });
      lines.push(
        [
          'Expense Reference',
          'Expense Date',
          'Merchant',
          'Supplier GSTIN',
          'Invoice Number',
          'Employee Name',
          'Account Code',
          'Account Name',
          'Taxable Value (INR)',
          'CGST (INR)',
          'SGST (INR)',
          'IGST (INR)',
          'Total Tax (INR)',
          'Gross Amount (INR)',
          'Currency',
        ]
          .map(csvCell)
          .join(','),
      );
      for (const e of rows) {
        const t = resolvedTax(e);
        lines.push(
          [
            expenseRef(e.id),
            dayString(e.expenseDate),
            e.merchant,
            e.supplierGstin ?? '',
            e.invoiceNumber ?? '',
            e.submitter.user.name,
            e.glAccount?.code ?? '',
            e.glAccount?.name ?? '',
            rupeesFixed(t.taxable),
            rupeesFixed(t.cgst),
            rupeesFixed(t.sgst),
            rupeesFixed(t.igst),
            rupeesFixed(t.totalTax),
            rupeesFixed(e.amountMinor),
            e.currency,
          ]
            .map(csvCell)
            .join(','),
        );
      }
      rowCount = rows.length;
    } else if (q.report === 'by-account') {
      const rows = await prisma.expense.findMany({
        where: { ...base, status: 'APPROVED' },
        select: {
          amountMinor: true,
          glAccountId: true,
          glAccount: { select: { code: true, name: true } },
        },
      });
      const map = new Map<string, { code: string; name: string; count: number; amountMinor: number }>();
      for (const r of rows) {
        const key = r.glAccountId ?? '__uncat__';
        const cur = map.get(key) ?? {
          code: r.glAccount?.code ?? '',
          name: r.glAccount?.name ?? 'Uncategorised',
          count: 0,
          amountMinor: 0,
        };
        cur.count++;
        cur.amountMinor += r.amountMinor;
        map.set(key, cur);
      }
      const sorted = [...map.values()].sort((a, b) => b.amountMinor - a.amountMinor);
      lines.push(['Account Code', 'Account Name', 'Approved Expenses', 'Total Amount (INR)'].map(csvCell).join(','));
      for (const item of sorted) {
        lines.push([item.code, item.name, item.count, rupeesFixed(item.amountMinor)].map(csvCell).join(','));
      }
      rowCount = sorted.length;
    } else if (q.report === 'by-employee') {
      const rows = await prisma.expense.findMany({
        where: { ...base, status: 'APPROVED' },
        select: {
          amountMinor: true,
          submitterId: true,
          submitter: {
            select: {
              employeeCode: true,
              user: { select: { name: true, email: true } },
            },
          },
        },
      });
      const map = new Map<
        string,
        { name: string; email: string; code: string; count: number; amountMinor: number }
      >();
      for (const r of rows) {
        const cur = map.get(r.submitterId) ?? {
          name: r.submitter.user.name,
          email: r.submitter.user.email,
          code: r.submitter.employeeCode ?? '',
          count: 0,
          amountMinor: 0,
        };
        cur.count++;
        cur.amountMinor += r.amountMinor;
        map.set(r.submitterId, cur);
      }
      const sorted = [...map.values()].sort((a, b) => b.amountMinor - a.amountMinor);
      lines.push(
        ['Employee Name', 'Employee Email', 'Employee Code', 'Approved Expenses', 'Total Amount (INR)']
          .map(csvCell)
          .join(','),
      );
      for (const item of sorted) {
        lines.push([item.name, item.email, item.code, item.count, rupeesFixed(item.amountMinor)].map(csvCell).join(','));
      }
      rowCount = sorted.length;
    } else if (q.report === 'by-department') {
      const items = await departmentBreakdown(base, orgId);
      lines.push(['Department', 'Cost Centre', 'Approved Expenses', 'Total Amount (INR)'].map(csvCell).join(','));
      for (const item of items) {
        lines.push([item.name, item.costCentre, item.count, rupeesFixed(item.amountMinor)].map(csvCell).join(','));
      }
      rowCount = items.length;
    } else if (q.report === 'violations') {
      const rows = await prisma.policyViolation.findMany({
        where: {
          organizationId: orgId,
          expense: { ...base, status: { notIn: ['DRAFT', 'NEEDS_CONFIRMATION'] } },
        },
        include: {
          expense: {
            select: {
              id: true,
              expenseDate: true,
              merchant: true,
              amountMinor: true,
              status: true,
              submitter: { select: { user: { select: { name: true } } } },
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      });
      lines.push(
        [
          'Expense Reference',
          'Expense Date',
          'Employee Name',
          'Merchant',
          'Amount (INR)',
          'Expense Status',
          'Policy Name',
          'Policy Version',
          'Severity',
          'Message',
        ]
          .map(csvCell)
          .join(','),
      );
      for (const v of rows) {
        lines.push(
          [
            expenseRef(v.expense.id),
            dayString(v.expense.expenseDate),
            v.expense.submitter.user.name,
            v.expense.merchant,
            rupeesFixed(v.expense.amountMinor),
            v.expense.status,
            v.policyName,
            v.policyVersion,
            v.severity,
            v.message,
          ]
            .map(csvCell)
            .join(','),
        );
      }
      rowCount = rows.length;
    } else {
      const rows = await prisma.expense.findMany({
        where: { ...base, status: { notIn: ['DRAFT', 'NEEDS_CONFIRMATION'] } },
        include: {
          submitter: { select: { employeeCode: true, user: { select: { name: true, email: true } } } },
          glAccount: { select: { code: true, name: true } },
          reimbursement: { select: { status: true, reimbursedAt: true, reference: true } },
        },
        orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }],
      });
      lines.push(
        [
          'Expense Reference',
          'Expense Date',
          'Status',
          'Employee Name',
          'Employee Email',
          'Employee Code',
          'Merchant',
          'Business Purpose',
          'Account Code',
          'Account Name',
          'Payment Method',
          'Amount (INR)',
          'Currency',
          'Reimbursement Status',
          'Reimbursed Date',
          'Payment Reference',
        ]
          .map(csvCell)
          .join(','),
      );
      for (const e of rows) {
        const rStatus =
          e.status !== 'APPROVED'
            ? ''
            : e.reimbursement?.status === 'REIMBURSED'
              ? 'REIMBURSED'
              : 'PENDING';
        lines.push(
          [
            expenseRef(e.id),
            dayString(e.expenseDate),
            e.status,
            e.submitter.user.name,
            e.submitter.user.email,
            e.submitter.employeeCode ?? '',
            e.merchant,
            e.businessPurpose,
            e.glAccount?.code ?? '',
            e.glAccount?.name ?? '',
            e.paymentMethod,
            rupeesFixed(e.amountMinor),
            e.currency,
            rStatus,
            e.reimbursement?.reimbursedAt ? dayString(e.reimbursement.reimbursedAt) : '',
            e.reimbursement?.reference ?? '',
          ]
            .map(csvCell)
            .join(','),
        );
      }
      rowCount = rows.length;
    }

    await audit(prisma, {
      orgId,
      actorId: req.ctx.memberId,
      action: 'reports.exported',
      entityType: 'Report',
      entityId: orgId,
      after: {
        report: q.report,
        from: q.from,
        to: q.to,
        count: rowCount,
      },
      ip: clientIp(req),
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="report-${q.report}-${q.from}-to-${q.to}.csv"`,
    );
    res.send(lines.join('\r\n') + '\r\n');
  }),
);
