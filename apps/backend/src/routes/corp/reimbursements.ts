import { Router } from 'express';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import {
  MarkReimbursedSchema,
  ReimbursementExportQuerySchema,
  ReimbursementListQuerySchema,
} from '@repo/validators';
import { HttpError, parse, requireOrg, requireRole, wrap } from '../../lib';
import { audit, clientIp } from '../../audit';
import { notifyInApp } from '../../notifications';
import { visibleMemberIds } from '../../rbac';
import { dayString, toDate, todayIn } from '../../expenseService';
import { expenseRef, reimbursedText } from '../../pipeline/interactive';
import { reimbursedEmail } from '../../emailTemplates';
import { WEB_URL, sendMail } from '../../mail';
import { notifyExpense } from '../../channels/notify';
import { inr } from '../../policyEngine';

export const reimbursements = Router();

const rowInclude = {
  submitter: {
    select: {
      id: true,
      employeeCode: true,
      user: { select: { name: true, email: true } },
    },
  },
  glAccount: { select: { id: true, code: true, name: true } },
  reimbursement: {
    select: {
      id: true,
      status: true,
      reimbursedAt: true,
      reference: true,
      createdAt: true,
      recordedBy: { select: { id: true, user: { select: { name: true } } } },
    },
  },
} as const;

type ReimbursableRow = Prisma.ExpenseGetPayload<{ include: typeof rowInclude }>;

function shapeRow(e: ReimbursableRow) {
  const r = e.reimbursement;
  const status: 'PENDING' | 'REIMBURSED' = r?.status === 'REIMBURSED' ? 'REIMBURSED' : 'PENDING';
  return {
    expenseId: e.id,
    expenseReference: expenseRef(e.id),
    merchant: e.merchant,
    expenseDate: dayString(e.expenseDate),
    amountMinor: e.amountMinor,
    currency: e.currency,
    paymentMethod: e.paymentMethod,
    businessPurpose: e.businessPurpose,
    glAccount: e.glAccount,
    submitter: {
      id: e.submitter.id,
      name: e.submitter.user.name,
      email: e.submitter.user.email,
      employeeCode: e.submitter.employeeCode,
    },
    status,
    reimbursedAt: r?.reimbursedAt ? dayString(r.reimbursedAt) : null,
    reference: r?.reference ?? null,
    recordedBy: r?.recordedBy?.user.name ?? null,
  };
}

function statusFilter(status: 'pending' | 'reimbursed' | 'all'): Prisma.ExpenseWhereInput {
  if (status === 'pending') {
    return {
      OR: [{ reimbursement: { is: null } }, { reimbursement: { is: { status: 'PENDING' } } }],
    };
  }
  if (status === 'reimbursed') {
    return { reimbursement: { is: { status: 'REIMBURSED' } } };
  }
  return {};
}

function reimbursementFilters(status: 'pending' | 'reimbursed' | 'all', search?: string): Prisma.ExpenseWhereInput[] {
  const filters = [statusFilter(status)];
  if (search) {
    filters.push({
      OR: [
        { merchant: { contains: search, mode: 'insensitive' } },
        { businessPurpose: { contains: search, mode: 'insensitive' } },
        { invoiceNumber: { contains: search, mode: 'insensitive' } },
        { reimbursement: { is: { reference: { contains: search, mode: 'insensitive' } } } },
      ],
    });
  }
  return filters;
}

/** Escape a CSV cell and neutralise spreadsheet formula injection (=, +, -, @, tab, CR). */
function csvCell(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return '';
  let s = String(val);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

async function notifyReimbursed(opts: {
  orgId: string;
  expenseId: string;
  submitterId: string;
  submitterName: string;
  submitterEmail: string;
  merchant: string;
  amountMinor: number;
  reimbursedAt: string;
  reference: string;
  recordedBy: string;
}) {
  try {
    const mail = reimbursedEmail({
      name: opts.submitterName,
      merchant: opts.merchant,
      amount: inr(opts.amountMinor),
      reimbursedAt: opts.reimbursedAt,
      reference: opts.reference,
      recordedBy: opts.recordedBy,
      link: `${WEB_URL}/expenses/${opts.expenseId}`,
    });
    await sendMail(opts.submitterEmail, mail.subject, mail.text, mail.html);
  } catch (e) {
    console.warn('[reimbursements] email failed:', (e as Error).message);
  }
  try {
    await notifyExpense(opts.orgId, opts.submitterId, opts.expenseId, {
      kind: 'text',
      text: reimbursedText(expenseRef(opts.expenseId), opts.amountMinor, opts.reference, opts.reimbursedAt),
    });
  } catch (e) {
    console.warn('[reimbursements] chat notice failed:', (e as Error).message);
  }
}

// ── List approved expenses awaiting or completed reimbursement ───────────────
// Finance Admin sees everyone in the organisation; Managers see their team; Employees see their own.
reimbursements.get(
  '/corp/reimbursements',
  requireOrg,
  wrap(async (req, res) => {
    const q = parse<{
      status: 'pending' | 'reimbursed';
      from?: string;
      to?: string;
      q?: string;
      page: number;
      limit: number;
    }>(ReimbursementListQuerySchema, req.query);

    const ids = await visibleMemberIds(req.ctx);

    const where: Prisma.ExpenseWhereInput = {
      organizationId: req.ctx.orgId,
      status: 'APPROVED',
      ...(ids ? { submitterId: { in: ids } } : {}),
      ...(q.from || q.to
        ? { expenseDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } }
        : {}),
      AND: reimbursementFilters(q.status, q.q),
    };

    const [total, agg, rows] = await Promise.all([
      prisma.expense.count({ where }),
      prisma.expense.aggregate({ where, _sum: { amountMinor: true } }),
      prisma.expense.findMany({
        where,
        include: rowInclude,
        orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }],
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
    ]);

    res.json({
      items: rows.map(shapeRow),
      page: q.page,
      limit: q.limit,
      total,
      totalAmountMinor: agg._sum.amountMinor ?? 0,
    });
  }),
);

// ── Audited CSV export for payroll / accounting (Finance Admin only) ─────────
reimbursements.get(
  '/corp/reimbursements/export',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const orgId = req.ctx.orgId!;
    const q = parse<ReturnType<typeof ReimbursementExportQuerySchema.parse>>(ReimbursementExportQuerySchema, req.query);

    const [org, rows] = await Promise.all([
      prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { timezone: true } }),
      prisma.expense.findMany({
        where: {
          organizationId: orgId,
          status: 'APPROVED',
          ...(q.from || q.to
            ? { expenseDate: { ...(q.from ? { gte: toDate(q.from) } : {}), ...(q.to ? { lte: toDate(q.to) } : {}) } }
            : {}),
          AND: reimbursementFilters(q.status, q.q),
        },
        include: {
          ...rowInclude,
          submitter: {
            select: {
              ...rowInclude.submitter.select,
              department: { select: { name: true, costCentre: true } },
            },
          },
        },
        orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }],
      }),
    ]);

    await audit(prisma, {
      orgId,
      actorId: req.ctx.memberId,
      action: 'reimbursements.exported',
      entityType: 'Reimbursement',
      entityId: orgId,
      after: {
        status: q.status,
        from: q.from ?? null,
        to: q.to ?? null,
        format: q.format,
        filtered: Boolean(q.q),
        count: rows.length,
      },
      ip: clientIp(req),
    });

    const headers = [
      'Expense Reference',
      'Expense Date',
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
      'Recorded By',
    ];
    if (q.format === 'accounting') {
      headers.push('Expense ID', 'Current Department', 'Current Cost Centre', 'Project Reference',
        'Invoice Number', 'Supplier GSTIN', 'CGST (INR)', 'SGST (INR)', 'IGST (INR)', 'Total GST (INR)');
    }

    const lines = [headers.map(csvCell).join(',')];
    const taxAmount = (minor: number | null) => minor == null ? '' : (minor / 100).toFixed(2);
    for (const e of rows) {
      const item = shapeRow(e);
      lines.push(
        [
          item.expenseReference,
          item.expenseDate,
          item.submitter.name,
          item.submitter.email,
          item.submitter.employeeCode ?? '',
          item.merchant,
          item.businessPurpose,
          item.glAccount?.code ?? '',
          item.glAccount?.name ?? '',
          item.paymentMethod,
          (item.amountMinor / 100).toFixed(2),
          item.currency,
          item.status,
          item.reimbursedAt ?? '',
          item.reference ?? '',
          item.recordedBy ?? '',
          ...(q.format === 'accounting' ? [
            e.id,
            e.submitter.department?.name,
            e.submitter.department?.costCentre,
            e.projectRef, e.invoiceNumber, e.supplierGstin,
            taxAmount(e.taxCgstMinor), taxAmount(e.taxSgstMinor), taxAmount(e.taxIgstMinor), taxAmount(e.taxTotalMinor),
          ] : []),
        ]
          .map(csvCell)
          .join(','),
      );
    }

    const today = todayIn(org.timezone);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="reimbursements-${q.status}-${today}.csv"`);
    res.send(lines.join('\r\n') + '\r\n');
  }),
);

// ── Mark an approved expense reimbursed with date + UTR/payment reference ────
reimbursements.post(
  '/corp/reimbursements/:expenseId/mark',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const orgId = req.ctx.orgId!;
    const actorMemberId = req.ctx.memberId!;
    const body = parse<{ reimbursedAt?: string; reference: string }>(MarkReimbursedSchema, req.body);

    const [org, actor, current] = await Promise.all([
      prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { timezone: true } }),
      prisma.orgMember.findUniqueOrThrow({
        where: { id: actorMemberId },
        include: { user: { select: { name: true } } },
      }),
      prisma.expense.findFirst({
        where: { id: req.params.expenseId, organizationId: orgId },
        include: rowInclude,
      }),
    ]);

    if (!current) throw new HttpError(404, 'Expense not found');
    if (current.status !== 'APPROVED') {
      throw new HttpError(409, 'Only an approved expense can be marked reimbursed');
    }
    if (current.reimbursement?.status === 'REIMBURSED') {
      throw new HttpError(409, 'This expense has already been marked reimbursed');
    }

    const today = todayIn(org.timezone);
    const reimbursedAt = body.reimbursedAt ?? today;
    if (reimbursedAt > today) {
      throw new HttpError(400, 'The reimbursement date cannot be in the future');
    }

    const updated = await prisma.$transaction(async (tx) => {
      // Serialize payout recording per expense so a second request cannot overwrite the first reference.
      await tx.$queryRaw`SELECT "id" FROM "Expense"
        WHERE "id" = ${current.id} AND "organizationId" = ${orgId} FOR UPDATE`;
      const fresh = await tx.expense.findFirst({
        where: { id: current.id, organizationId: orgId },
        include: { reimbursement: true },
      });
      if (!fresh) throw new HttpError(404, 'Expense not found');
      if (fresh.status !== 'APPROVED') {
        throw new HttpError(409, 'Only an approved expense can be marked reimbursed');
      }
      if (fresh.reimbursement?.status === 'REIMBURSED') {
        throw new HttpError(409, 'This expense has already been marked reimbursed');
      }

      const r = await tx.reimbursement.upsert({
        where: { expenseId: current.id },
        create: {
          organizationId: orgId,
          expenseId: current.id,
          status: 'REIMBURSED',
          reimbursedAt: toDate(reimbursedAt),
          reference: body.reference,
          recordedById: actorMemberId,
        },
        update: {
          status: 'REIMBURSED',
          reimbursedAt: toDate(reimbursedAt),
          reference: body.reference,
          recordedById: actorMemberId,
        },
      });

      await audit(tx, {
        orgId,
        actorId: actorMemberId,
        action: 'expense.reimbursed',
        entityType: 'Expense',
        entityId: current.id,
        before: { reimbursementStatus: fresh.reimbursement?.status ?? 'PENDING' },
        after: {
          reimbursementId: r.id,
          reimbursementStatus: 'REIMBURSED',
          reimbursedAt,
          reference: body.reference,
        },
        ip: clientIp(req),
      });

      await notifyInApp(tx, fresh, [fresh.submitterId], 'REIMBURSED');
      return tx.expense.findUniqueOrThrow({
        where: { id: current.id },
        include: rowInclude,
      });
    });

    void notifyReimbursed({
      orgId,
      expenseId: updated.id,
      submitterId: updated.submitter.id,
      submitterName: updated.submitter.user.name,
      submitterEmail: updated.submitter.user.email,
      merchant: updated.merchant,
      amountMinor: updated.amountMinor,
      reimbursedAt,
      reference: body.reference,
      recordedBy: actor.user.name,
    });

    res.json(shapeRow(updated));
  }),
);
