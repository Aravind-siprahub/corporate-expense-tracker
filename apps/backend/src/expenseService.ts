// Expense operations that more than one entry point needs: the web API and the chat channels (WhatsApp, Slack, email).
// Everything here takes an explicit `Actor` instead of an Express request, so every channel runs the very same rules:
// validation, company policies, approval routing, audit trail.
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import type { CreateExpenseFromReceiptSchema } from '@repo/validators';
import { ReceiptExtractionResultSchema, taxProblem } from '@repo/validators';
import { HttpError, type OrgRole } from './lib';
import { audit } from './audit';
import { assertNotBlocked, checkExpense, replaceViolations } from './policyService';
import type { Evaluation } from './policyEngine';
import { applyRouting, notifyRouted } from './approvalService';
import type { Route } from './approvalRouting';
import { computeCorrections } from './aiCorrections';
import { canEdit, canTransition, statusAfterEdit, type ExpenseStatus } from './expenseState';

export const expenseInclude = {
  submitter: { include: { user: { select: { name: true, email: true } } } },
  glAccount: { select: { id: true, code: true, name: true, active: true } },
  receipts: {
    select: {
      id: true,
      mimeType: true,
      sizeBytes: true,
      sha256: true,
      pageCount: true,
      extractionStatus: true,
      extractionModel: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'asc' },
  },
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
export type ExpenseRow = Prisma.ExpenseGetPayload<{ include: typeof expenseInclude }>;
const include = expenseInclude;

export const dayString = (d: Date) => d.toISOString().slice(0, 10);
export const toDate = (s: string) => new Date(`${s}T00:00:00.000Z`);

/** Today's date (YYYY-MM-DD) in the organisation's timezone, so "not in the future" is right around midnight IST. */
export function todayIn(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(),
  );
}

/** An expense can only be coded to an active account of the caller's own organisation. */
export async function assertAccountUsable(organizationId: string, glAccountId: string) {
  const a = await prisma.glAccount.findFirst({ where: { id: glAccountId, organizationId }, select: { active: true } });
  if (!a) throw new HttpError(400, 'That account was not found');
  if (!a.active) throw new HttpError(400, 'That account is no longer active');
}

export async function assertNotFuture(organizationId: string, expenseDate: string) {
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { timezone: true } });
  if (expenseDate > todayIn(org.timezone)) throw new HttpError(400, 'The expense date cannot be in the future');
}

export const expenseView = (e: ExpenseRow) => ({
  id: e.id,
  status: e.status,
  merchant: e.merchant,
  expenseDate: dayString(e.expenseDate),
  amountMinor: e.amountMinor,
  currency: e.currency,
  paymentMethod: e.paymentMethod,
  glAccountId: e.glAccountId,
  glAccount: e.glAccount,
  businessPurpose: e.businessPurpose,
  projectRef: e.projectRef,
  supplierGstin: e.supplierGstin,
  invoiceNumber: e.invoiceNumber,
  taxCgstMinor: e.taxCgstMinor,
  taxSgstMinor: e.taxSgstMinor,
  taxIgstMinor: e.taxIgstMinor,
  taxTotalMinor: e.taxTotalMinor,
  sourceChannel: e.sourceChannel,
  aiConfidence: e.aiConfidence,
  fieldConfidence: e.fieldConfidence,
  aiExtractedJson: e.aiExtractedJson,
  receipts: e.receipts,
  reimbursement: e.reimbursement
    ? {
        status: e.reimbursement.status,
        reimbursedAt: e.reimbursement.reimbursedAt ? dayString(e.reimbursement.reimbursedAt) : null,
        reference: e.reimbursement.reference,
        recordedBy: e.reimbursement.recordedBy?.user.name ?? null,
      }
    : null,
  submittedAt: e.submittedAt,
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
  submitter: { id: e.submitterId, name: e.submitter.user.name, email: e.submitter.user.email },
});

export const expenseSnapshot = (e: ExpenseRow) => ({
  merchant: e.merchant,
  expenseDate: dayString(e.expenseDate),
  amountMinor: e.amountMinor,
  status: e.status,
});

/** Who is doing something, and from where. The web API fills it from the logged-in user; channels from the verified identity. */
export interface Actor {
  orgId: string;
  memberId: string;
  userId: string;
  role: OrgRole;
  ip: string | null;
}

/** Where an expense came from. `messageId` makes a channel message create at most one expense. */
export interface Source {
  channel: 'APP' | 'WHATSAPP' | 'SLACK' | 'EMAIL' | 'CONSOLE';
  messageId?: string | null;
}

// ── Create NEEDS_CONFIRMATION from a receipt reading ────────────────────────
// Stores the AI-extracted values separately from what the employee enters or later corrects (for accuracy measurement).
// Manager receipts are submitted as soon as the expense has valid details.
export async function createFromReceipt(
  actor: Actor,
  body: ReturnType<typeof CreateExpenseFromReceiptSchema.parse>,
  source: Source = { channel: 'APP' },
): Promise<ExpenseRow> {
  const orgId = actor.orgId;
  const memberId = actor.memberId;

  const receipt = await prisma.receipt.findFirst({ where: { id: body.receiptId, organizationId: orgId } });
  if (!receipt) throw new HttpError(404, 'Receipt not found');
  if (receipt.uploaderId !== memberId) {
    throw new HttpError(403, 'Only the person who uploaded this receipt can create an expense from it');
  }
  if (receipt.expenseId) {
    if (actor.role !== 'MANAGER') throw new HttpError(409, 'This receipt is already linked to an expense');
    const existing = await prisma.expense.findFirst({
      where: { id: receipt.expenseId, organizationId: orgId, submitterId: memberId },
      include,
    });
    if (!existing) throw new HttpError(409, 'This receipt is already linked to an expense');
    return submitManagerReceipt(actor, existing);
  }

  const parsedExtraction = receipt.extractedJson ? ReceiptExtractionResultSchema.safeParse(receipt.extractedJson) : null;
  const ext = parsedExtraction?.success ? parsedExtraction.data : null;

  // Resolve suggested account ID if caller didn't explicitly override glAccountId
  let glAccountId: string | null = body.glAccountId !== undefined ? body.glAccountId : null;
  if (body.glAccountId === undefined && ext?.suggestedAccount?.code) {
    const acc = await prisma.glAccount.findFirst({
      where: { organizationId: orgId, code: ext.suggestedAccount.code, active: true },
      select: { id: true },
    });
    glAccountId = acc?.id ?? null;
  }
  if (glAccountId) await assertAccountUsable(orgId, glAccountId);

  const org = await prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { timezone: true } });
  const today = todayIn(org.timezone);

  const merchant = (body.merchant ?? ext?.fields.merchant ?? 'Receipt expense').trim().slice(0, 120);
  if (merchant.length < 2) throw new HttpError(400, 'merchant: Enter the merchant');

  const expenseDate = body.expenseDate ?? ext?.fields.expenseDate ?? today;
  if (expenseDate > today) throw new HttpError(400, 'The expense date cannot be in the future');

  const amountMinor = body.amountMinor ?? ext?.fields.amountMinor ?? null;
  if (amountMinor == null || amountMinor <= 0 || amountMinor > 2_000_000_000) {
    throw new HttpError(400, 'amountMinor: Enter an amount greater than zero');
  }

  // The employee's choice wins, then what the receipt itself shows. If neither is known it is recorded as OTHER,
  // never as a guessed method.
  const paymentMethod = body.paymentMethod ?? ext?.fields.paymentMethod ?? 'OTHER';
  const businessPurpose = (body.businessPurpose ?? `Receipt from ${merchant}`).trim().slice(0, 300);
  if (businessPurpose.length < 3) throw new HttpError(400, 'businessPurpose: Enter the business purpose');

  const supplierGstin = body.supplierGstin !== undefined ? body.supplierGstin : (ext?.fields.supplierGstin ?? null);
  const invoiceNumber = body.invoiceNumber !== undefined ? body.invoiceNumber : (ext?.fields.invoiceNumber ?? null);
  const taxCgstMinor = body.taxCgstMinor !== undefined ? body.taxCgstMinor : (ext?.fields.taxCgstMinor ?? null);
  const taxSgstMinor = body.taxSgstMinor !== undefined ? body.taxSgstMinor : (ext?.fields.taxSgstMinor ?? null);
  const taxIgstMinor = body.taxIgstMinor !== undefined ? body.taxIgstMinor : (ext?.fields.taxIgstMinor ?? null);
  const taxTotalMinor = body.taxTotalMinor !== undefined ? body.taxTotalMinor : (ext?.fields.taxTotalMinor ?? null);

  const problem = taxProblem({ amountMinor, taxCgstMinor, taxSgstMinor, taxIgstMinor, taxTotalMinor });
  if (problem) throw new HttpError(400, problem);

  // Keep the original AI values separate from what the employee enters or later edits
  const aiSnapshot = ext
    ? { model: receipt.extractionModel, fields: ext.fields, suggestedAccount: ext.suggestedAccount, flags: ext.flags }
    : null;

  const expense = await prisma.$transaction(async (tx) => {
    const e = await tx.expense.create({
      data: {
        organizationId: orgId,
        submitterId: memberId,
        merchant,
        expenseDate: toDate(expenseDate),
        amountMinor,
        paymentMethod,
        glAccountId,
        businessPurpose,
        projectRef: body.projectRef ?? null,
        supplierGstin,
        invoiceNumber,
        taxCgstMinor,
        taxSgstMinor,
        taxIgstMinor,
        taxTotalMinor,
        sourceChannel: source.channel,
        sourceMessageId: source.messageId ?? null,
        status: 'NEEDS_CONFIRMATION',
        aiConfidence: ext?.overallConfidence ?? null,
        fieldConfidence: (ext?.fieldConfidence ?? undefined) as Prisma.InputJsonValue | undefined,
        aiExtractedJson: (aiSnapshot ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
    const attached = await tx.receipt.updateMany({
      where: { id: receipt.id, organizationId: orgId, uploaderId: memberId, expenseId: null },
      data: { expenseId: e.id },
    });
    if (!attached.count) throw new HttpError(409, 'This receipt is already linked to an expense');
    const full = await tx.expense.findUniqueOrThrow({ where: { id: e.id }, include });
    await audit(tx, {
      orgId,
      actorId: memberId,
      action: 'expense.created_from_receipt',
      entityType: 'Expense',
      entityId: e.id,
      after: { ...expenseSnapshot(full), receiptId: receipt.id, channel: source.channel },
      ip: actor.ip,
    });
    return full;
  });
  return submitManagerReceipt(actor, expense);
}

async function submitManagerReceipt(actor: Actor, expense: ExpenseRow): Promise<ExpenseRow> {
  if (actor.role !== 'MANAGER' || (expense.status !== 'NEEDS_CONFIRMATION' && !canRetryManagerReceipt(actor, expense))) {
    return expense;
  }
  try {
    return await submitExpense(actor, expense, { automatic: true });
  } catch (error) {
    // Keep the draft available for correction if an organization policy blocks submission.
    if (error instanceof HttpError && error.status === 422) return expense;
    throw error;
  }
}

// ── Create NEEDS_CONFIRMATION from a typed message ("Spent ₹450 on a taxi for a client meeting") ──
export interface TextExpenseInput {
  merchant: string;
  expenseDate: string;
  amountMinor: number;
  businessPurpose: string;
  glAccountId: string | null;
  /** What the parser understood, kept separately like a receipt reading (for accuracy measurement). */
  aiSnapshot: Record<string, unknown>;
}

export async function createFromText(actor: Actor, input: TextExpenseInput, source: Source): Promise<ExpenseRow> {
  const orgId = actor.orgId;
  await assertNotFuture(orgId, input.expenseDate);
  if (input.glAccountId) await assertAccountUsable(orgId, input.glAccountId);
  return prisma.$transaction(async (tx) => {
    const e = await tx.expense.create({
      data: {
        organizationId: orgId,
        submitterId: actor.memberId,
        merchant: input.merchant,
        expenseDate: toDate(input.expenseDate),
        amountMinor: input.amountMinor,
        // A typed message does not say how it was paid; the employee can correct it.
        paymentMethod: 'OTHER',
        glAccountId: input.glAccountId,
        businessPurpose: input.businessPurpose,
        sourceChannel: source.channel,
        sourceMessageId: source.messageId ?? null,
        status: 'NEEDS_CONFIRMATION',
        aiExtractedJson: input.aiSnapshot as Prisma.InputJsonValue,
      },
      include,
    });
    await audit(tx, {
      orgId,
      actorId: actor.memberId,
      action: 'expense.created_from_text',
      entityType: 'Expense',
      entityId: e.id,
      after: { ...expenseSnapshot(e), channel: source.channel },
      ip: actor.ip,
    });
    return e;
  });
}

// ── Edit (the owner changes fields) ─────────────────────────────────────────
export async function editExpense(actor: Actor, current: ExpenseRow, body: Record<string, unknown>): Promise<ExpenseRow> {
  const orgId = actor.orgId;
  if (!canEdit(current.status)) throw new HttpError(409, 'This expense can no longer be edited');

  // Cross-field rules are checked on the result of the edit, not on the patch alone.
  const merged = { ...expenseView(current), ...body } as ReturnType<typeof expenseView> & Record<string, unknown>;
  const problem = taxProblem(merged);
  if (problem) throw new HttpError(400, problem);
  if (typeof body.expenseDate === 'string') await assertNotFuture(orgId, body.expenseDate);
  if (typeof body.glAccountId === 'string' && body.glAccountId !== current.glAccountId) {
    await assertAccountUsable(orgId, body.glAccountId);
  }

  const before = expenseView(current) as Record<string, unknown>;
  const changed = Object.keys(body).filter((k) => JSON.stringify(body[k] ?? null) !== JSON.stringify(before[k] ?? null));
  if (changed.length === 0) return current;

  const nextStatus = statusAfterEdit(current.status);

  // An edit to a submitted expense is checked against the rules again; a BLOCK rule refuses the edit.
  let evaluation: Evaluation | null = null;
  if (nextStatus === 'PENDING_APPROVAL') {
    evaluation = await checkExpense(
      prisma,
      orgId,
      {
        amountMinor: merged.amountMinor as number,
        expenseDate: merged.expenseDate as string,
        merchant: merged.merchant as string,
        supplierGstin: (merged.supplierGstin as string | null) ?? null,
        glAccountId: (merged.glAccountId as string | null) ?? null,
      },
      { submitterId: current.submitterId, excludeExpenseId: current.id },
    );
    assertNotBlocked(evaluation);
  }
  // A reviewer must see the current version, even if the edit only changed invoice or GST details.
  const approvalReset = evaluation !== null;

  let resubmitPlan: Route | null = null;
  const updated = await prisma.$transaction(async (tx) => {
    // The status guard makes a concurrent withdraw or decision win over this edit.
    const r = await tx.expense.updateMany({
      where: { id: current.id, organizationId: orgId, status: current.status, updatedAt: current.updatedAt },
      data: {
        ...Object.fromEntries(changed.map((k) => [k, k === 'expenseDate' ? toDate(body[k] as string) : body[k]])),
        status: nextStatus,
        ...(approvalReset ? { submittedAt: new Date(), approverId: null } : {}),
      },
    });
    if (!r.count) throw new HttpError(409, 'This expense changed while you were editing. Reload and try again.');
    const e = await tx.expense.findUniqueOrThrow({ where: { id: current.id }, include });
    if (evaluation) await replaceViolations(tx, orgId, current.id, evaluation);
    await audit(tx, {
      orgId,
      actorId: actor.memberId,
      action: 'expense.updated',
      entityType: 'Expense',
      entityId: current.id,
      before: { ...Object.fromEntries(changed.map((k) => [k, before[k]])), status: current.status },
      after: { ...Object.fromEntries(changed.map((k) => [k, body[k] ?? null])), status: e.status, approvalReset },
      ip: actor.ip,
    });
    if (evaluation) {
      // Edits restart the approval route and retain the previous decisions in history.
      resubmitPlan = await applyRouting(tx, {
        orgId,
        expenseId: current.id,
        submitterId: current.submitterId,
        evaluation,
        actorId: actor.memberId,
        ip: actor.ip,
      });
      return tx.expense.findUniqueOrThrow({ where: { id: current.id }, include });
    }
    return e;
  });
  if (resubmitPlan && evaluation) void notifyRouted(orgId, current.id, resubmitPlan, evaluation.needsReview);
  return updated;
}

// ── Submit for approval ─────────────────────────────────────────────────────
// Checks the company rules first (a BLOCK rule leaves the expense as it was), records what the employee corrected on an
// AI-read expense, then routes it to an approver or approves it automatically.
export function canRetryManagerReceipt(actor: Actor, expense: ExpenseRow) {
  return actor.role === 'MANAGER' && expense.submitterId === actor.memberId && expense.organizationId === actor.orgId &&
    !expense.approverId && expense.receipts.length > 0 &&
    (expense.status === 'PENDING_FINANCE_APPROVAL' || expense.status === 'PENDING_APPROVAL');
}

export async function submitExpense(actor: Actor, current: ExpenseRow, { automatic = false } = {}): Promise<ExpenseRow> {
  const orgId = actor.orgId;
  const to: ExpenseStatus = 'PENDING_APPROVAL';
  const retryManagerReceipt = canRetryManagerReceipt(actor, current);
  if (!canTransition(current.status, to) && !retryManagerReceipt) {
    throw new HttpError(409, `An expense that is ${current.status.toLowerCase().replace(/_/g, ' ')} cannot be submitted`);
  }
  const evaluation: Evaluation = await checkExpense(
    prisma,
    orgId,
    {
      amountMinor: current.amountMinor,
      expenseDate: dayString(current.expenseDate),
      merchant: current.merchant,
      supplierGstin: current.supplierGstin,
      glAccountId: current.glAccountId,
    },
    { submitterId: current.submitterId, excludeExpenseId: current.id },
  );
  assertNotBlocked(evaluation);

  const corrections =
    current.status === 'NEEDS_CONFIRMATION'
      ? computeCorrections(current.aiExtractedJson, {
          merchant: current.merchant,
          expenseDate: dayString(current.expenseDate),
          amountMinor: current.amountMinor,
          supplierGstin: current.supplierGstin,
          invoiceNumber: current.invoiceNumber,
          taxCgstMinor: current.taxCgstMinor,
          taxSgstMinor: current.taxSgstMinor,
          taxIgstMinor: current.taxIgstMinor,
          taxTotalMinor: current.taxTotalMinor,
          accountCode: current.glAccount?.code ?? null,
        })
      : null;

  let plan: Route | null = null;
  const result = await prisma.$transaction(async (tx) => {
    const hashes = [...new Set(current.receipts.map((receipt) => receipt.sha256))].sort();
    for (const hash of hashes) {
      // Same submitter and file bytes serialize even when the receipt was uploaded twice.
      const key = JSON.stringify([orgId, current.submitterId, hash]);
      await tx.$queryRaw`SELECT true FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    }
    if (hashes.length) {
      const duplicate = await tx.receipt.findFirst({
        where: {
          organizationId: orgId,
          sha256: { in: hashes },
          expense: {
            id: { not: current.id },
            submitterId: current.submitterId,
            status: { notIn: ['DRAFT', 'NEEDS_CONFIRMATION', 'REJECTED', 'WITHDRAWN'] },
          },
        },
        select: { id: true },
      });
      if (duplicate) throw new HttpError(409, 'You already submitted this receipt on another expense.');
    }
    const r = await tx.expense.updateMany({
      where: { id: current.id, organizationId: orgId, status: current.status, approverId: current.approverId, updatedAt: current.updatedAt },
      data: {
        status: to,
        submittedAt: retryManagerReceipt ? current.submittedAt ?? new Date() : new Date(),
        ...(corrections ? { aiCorrections: corrections as unknown as Prisma.InputJsonValue } : {}),
      },
    });
    if (!r.count) throw new HttpError(409, 'This expense changed. Reload and try again.');
    await replaceViolations(tx, orgId, current.id, evaluation);
    if (corrections) {
      await audit(tx, {
        orgId,
        actorId: actor.memberId,
        action: 'expense.confirmed',
        entityType: 'Expense',
        entityId: current.id,
        after: {
          correctedFields: corrections.corrected.map((c) => c.field),
          accountAccepted: corrections.account.accepted,
          ...(automatic ? { automatic: true } : {}),
        },
        ip: actor.ip,
      });
    }
    await audit(tx, {
      orgId,
      actorId: actor.memberId,
      action: 'expense.submitted',
      entityType: 'Expense',
      entityId: current.id,
      before: { status: current.status },
      after: { status: to, ...(automatic || retryManagerReceipt ? { automatic: true } : {}) },
      ip: actor.ip,
    });
    plan = await applyRouting(tx, {
      orgId,
      expenseId: current.id,
      submitterId: current.submitterId,
      retryManagerReceipt,
      evaluation,
      actorId: actor.memberId,
      ip: actor.ip,
    });
    return tx.expense.findUniqueOrThrow({ where: { id: current.id }, include });
  });
  if (plan) void notifyRouted(orgId, current.id, plan, evaluation.needsReview);
  return result;
}

// ── Discard an unconfirmed (or draft) expense ───────────────────────────────
// A discarded expense's receipt stays stored, unlinked, and can be used to start again.
export async function discardExpense(actor: Actor, current: ExpenseRow): Promise<void> {
  const orgId = actor.orgId;
  if (current.status !== 'DRAFT' && current.status !== 'NEEDS_CONFIRMATION') {
    throw new HttpError(409, 'Only a draft or an unconfirmed expense can be deleted. Withdraw submitted expenses instead.');
  }
  const discard = current.status === 'NEEDS_CONFIRMATION';
  await prisma.$transaction(async (tx) => {
    const r = await tx.expense.deleteMany({ where: { id: current.id, organizationId: orgId, status: current.status } });
    if (!r.count) throw new HttpError(409, 'This expense changed. Reload and try again.');
    await audit(tx, {
      orgId,
      actorId: actor.memberId,
      action: discard ? 'expense.discarded' : 'expense.deleted',
      entityType: 'Expense',
      entityId: current.id,
      before: expenseSnapshot(current),
      ip: actor.ip,
    });
  });
}
