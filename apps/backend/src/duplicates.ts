// Spotting receipts and expenses that may have been claimed twice.
//
// This only INFORMS: employees, approvers and finance see the warning. Whether a duplicate must be blocked or sent for
// review is a company decision, made with the existing "possible duplicate" policy rule (DUPLICATE_WINDOW), not here.
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import { PENDING_STATUSES } from './expenseState';

/** An expense in these states is a live claim. Drafts, withdrawn and rejected ones do not count as "already claimed". */
const LIVE = ['NEEDS_CONFIRMATION', ...PENDING_STATUSES, 'NEEDS_CLARIFICATION', 'APPROVED'] as const;

export type DuplicateReason =
  | 'SAME_FILE' // the very same receipt file was uploaded before
  | 'SAME_INVOICE' // same supplier GSTIN and invoice number
  | 'SAME_DETAILS'; // same merchant, amount and date

export interface DuplicateMatch {
  reason: DuplicateReason;
  expenseId: string;
  merchant: string;
  amountMinor: number;
  expenseDate: string;
  status: string;
  /** Whose expense it is. The caller decides what the viewer may see. */
  submitterId: string;
  sameSubmitter: boolean;
}

export interface DuplicateQuery {
  orgId: string;
  /** The expense being checked: it never matches itself. */
  expenseId?: string;
  submitterId: string;
  receiptSha256?: string | null;
  supplierGstin?: string | null;
  invoiceNumber?: string | null;
  merchant: string;
  amountMinor: number;
  expenseDate: string; // YYYY-MM-DD
}

const norm = (s: string | null | undefined) => (s ?? '').trim().toUpperCase();

export async function findDuplicates(q: DuplicateQuery): Promise<DuplicateMatch[]> {
  const found = new Map<string, DuplicateMatch>();
  const day = new Date(`${q.expenseDate}T00:00:00.000Z`);
  const select = { id: true, merchant: true, amountMinor: true, expenseDate: true, status: true, submitterId: true } as const;
  const base: Prisma.ExpenseWhereInput = {
    organizationId: q.orgId,
    status: { notIn: ['DRAFT', 'REJECTED', 'WITHDRAWN'] },
    ...(q.expenseId ? { id: { not: q.expenseId } } : {}),
  };
  const add = (reason: DuplicateReason, e: { id: string; merchant: string; amountMinor: number; expenseDate: Date; status: string; submitterId: string }) => {
    // The strongest reason wins when one expense matches in several ways.
    if (found.has(e.id)) return;
    found.set(e.id, {
      reason,
      expenseId: e.id,
      merchant: e.merchant,
      amountMinor: e.amountMinor,
      expenseDate: e.expenseDate.toISOString().slice(0, 10),
      status: e.status,
      submitterId: e.submitterId,
      sameSubmitter: e.submitterId === q.submitterId,
    });
  };

  if (q.receiptSha256) {
    const receipts = await prisma.receipt.findMany({
      where: { organizationId: q.orgId, sha256: q.receiptSha256, expenseId: { not: null }, ...(q.expenseId ? { expenseId: { not: q.expenseId } } : {}) },
      select: { expenseId: true },
    });
    const ids = receipts.map((r) => r.expenseId!).filter(Boolean);
    if (ids.length) for (const e of await prisma.expense.findMany({ where: { ...base, id: { in: ids } }, select })) add('SAME_FILE', e);
  }

  const gstin = norm(q.supplierGstin);
  const invoice = norm(q.invoiceNumber);
  if (gstin && invoice) {
    const rows = await prisma.expense.findMany({
      where: { ...base, supplierGstin: { equals: gstin, mode: 'insensitive' }, invoiceNumber: { equals: invoice, mode: 'insensitive' } },
      select,
    });
    for (const e of rows) add('SAME_INVOICE', e);
  }

  const same = await prisma.expense.findMany({
    where: { ...base, amountMinor: q.amountMinor, expenseDate: day, merchant: { equals: q.merchant.trim(), mode: 'insensitive' } },
    select,
  });
  for (const e of same) add('SAME_DETAILS', e);

  return [...found.values()];
}

/**
 * What a viewer may be told. Their own matches (and those of people they can already see) come with details; anything
 * else is only counted, so nobody learns what colleagues have claimed.
 */
export function shapeForViewer(matches: DuplicateMatch[], visible: string[] | null) {
  const seen = (m: DuplicateMatch) => visible === null || visible.includes(m.submitterId);
  return {
    items: matches.filter(seen),
    hiddenCount: matches.filter((m) => !seen(m)).length,
  };
}

/**
 * The same receipt file uploaded before. Your own earlier uploads come with details; other people's are only counted,
 * and only when they belong to a live claim, so nobody learns what colleagues have claimed.
 */
export async function findSameFileUploads(orgId: string, sha256: string, excludeReceiptId: string, memberId: string) {
  const rows = await prisma.receipt.findMany({
    where: { organizationId: orgId, sha256, id: { not: excludeReceiptId } },
    select: {
      id: true,
      uploaderId: true,
      createdAt: true,
      expense: { select: { id: true, merchant: true, amountMinor: true, expenseDate: true, status: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  const live = (s?: string) => !!s && (LIVE as readonly string[]).includes(s);
  const mine = rows
    .filter((r) => r.uploaderId === memberId)
    .map((r) => ({
      receiptId: r.id,
      uploadedAt: r.createdAt.toISOString(),
      expense: r.expense
        ? { id: r.expense.id, merchant: r.expense.merchant, amountMinor: r.expense.amountMinor, expenseDate: r.expense.expenseDate.toISOString().slice(0, 10), status: r.expense.status }
        : null,
    }));
  const othersCount = rows.filter((r) => r.uploaderId !== memberId && live(r.expense?.status)).length;
  return { mine, othersCount };
}
