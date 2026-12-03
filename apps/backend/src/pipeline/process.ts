// The common processing pipeline. Every channel's messages end up here, and everything below is the same for all of them:
//
//   known sender -> read the message -> (receipt) store + AI extraction / (text) understand it
//                -> create an unconfirmed expense -> show what was understood -> wait for the employee
//                -> YES: company rules + approval routing (the same code as the web app) / NO: discard / fix a detail
//
// Nothing is ever submitted without the employee's YES.
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import { HttpError } from '../lib';
import { getAdapter, type MessageChannel } from '../channels/types';
import {
  createFromReceipt,
  createFromText,
  discardExpense,
  editExpense,
  expenseInclude,
  submitExpense,
  todayIn,
  dayString,
  type Actor,
  type ExpenseRow,
} from '../expenseService';
import { runExtractionForReceipt, storeReceipt } from '../receiptService';
import { getExtractor } from '../ai/extractor';
import { checkExpense } from '../policyService';
import { inr } from '../policyEngine';
import { audit } from '../audit';
import { parseAmount, parseDateInput, parsePaymentMethod, parseReply } from './replyParser';
import {
  COULD_NOT_READ,
  EARLIER_DRAFT_WAITING,
  HELP_TEXT,
  NOTHING_WAITING,
  UNSUPPORTED_FILE,
  UNSUPPORTED_MESSAGE,
  statusText,
  summaryText,
} from './format';

const LOW_CONFIDENCE = 0.75;
const STATE_HOURS = 24;

interface Ctx {
  actor: Actor;
  channel: MessageChannel;
  messageId: string;
  providerMessageId: string;
  timezone: string;
  say: (text: string) => void;
}

/** Runs one stored message through the pipeline. Returns what was said. Throws only for unexpected failures (the worker retries). */
export async function processMessage(id: string): Promise<string[]> {
  const msg = await prisma.inboundMessage.findUniqueOrThrow({ where: { id } });
  const replies: string[] = [];
  const say = (t: string) => replies.push(t);

  const member = msg.memberId
    ? await prisma.orgMember.findFirst({
        where: { id: msg.memberId, organizationId: msg.organizationId ?? undefined, active: true },
        include: { organization: { select: { timezone: true } } },
      })
    : null;
  if (!member || !msg.externalId) {
    say('Your expense account is not active any more, so I cannot take this. Please contact your finance team.');
  } else {
    const ctx: Ctx = {
      actor: { orgId: member.organizationId, memberId: member.id, userId: member.userId, role: member.role, ip: null },
      channel: msg.channel,
      messageId: msg.id,
      providerMessageId: msg.providerMessageId,
      timezone: member.organization.timezone,
      say,
    };
    try {
      await route(ctx, msg.text, msg.attachmentRef as { mimeType?: string; filename?: string; ref: Record<string, unknown> } | null);
    } catch (e) {
      // A refusal from the rules (for example "date in the future") is something to tell the employee, not an outage.
      if (e instanceof HttpError && e.status < 500) say(friendly(e));
      else throw e;
    }
  }

  await prisma.inboundMessage.update({ where: { id }, data: { replies } });
  if (member && msg.externalId) {
    const adapter = getAdapter(msg.channel);
    for (const r of replies) {
      try {
        await adapter.send(msg.externalId, r);
      } catch {
        console.warn(`[pipeline] could not send a reply on ${msg.channel}`);
      }
    }
  }
  return replies;
}

function friendly(e: HttpError): string {
  const details = e.details as { violations?: { message: string }[] } | undefined;
  if (details?.violations?.length) {
    const hasReceiptRule = details.violations.some((v) => /receipt/i.test(v.message));
    return [
      'I could not submit it, because it breaks a company rule:',
      ...details.violations.map((v) => `- ${v.message}`),
      hasReceiptRule ? 'Please send a photo of the receipt.' : 'Fix it (for example: amount 400) and reply YES again, or reply NO to cancel.',
    ].join('\n');
  }
  return e.message.replace(/^[a-zA-Z]+: /, '');
}

// ── What kind of message is this? ───────────────────────────────────────────

async function route(ctx: Ctx, text: string | null, attachment: { filename?: string; ref: Record<string, unknown> } | null) {
  if (attachment) return handleReceipt(ctx, attachment);
  if (text && text.trim()) return handleText(ctx, text.trim());
  ctx.say(UNSUPPORTED_MESSAGE);
}

// ── Conversation state ──────────────────────────────────────────────────────

async function getState(ctx: Ctx) {
  const s = await prisma.conversationState.findUnique({
    where: { memberId_channel: { memberId: ctx.actor.memberId, channel: ctx.channel } },
  });
  if (!s) return null;
  if (s.expiresAt < new Date()) {
    await prisma.conversationState.delete({ where: { id: s.id } }).catch(() => undefined);
    return null;
  }
  return s;
}

async function setState(ctx: Ctx, kind: 'AWAITING_CONFIRMATION' | 'AWAITING_AMOUNT', expenseId: string | null, data: Prisma.InputJsonValue | null = null) {
  const expiresAt = new Date(Date.now() + STATE_HOURS * 3_600_000);
  const key = { memberId_channel: { memberId: ctx.actor.memberId, channel: ctx.channel } };
  const jsonData = data ?? undefined;
  await prisma.conversationState.upsert({
    where: key,
    create: { organizationId: ctx.actor.orgId, memberId: ctx.actor.memberId, channel: ctx.channel, kind, expenseId, data: jsonData, expiresAt },
    update: { kind, expenseId, data: data ?? (null as unknown as undefined), expiresAt },
  });
}

async function clearState(ctx: Ctx) {
  await prisma.conversationState.deleteMany({ where: { memberId: ctx.actor.memberId, channel: ctx.channel } });
}

const loadOwned = (ctx: Ctx, id: string) =>
  prisma.expense.findFirst({ where: { id, organizationId: ctx.actor.orgId, submitterId: ctx.actor.memberId }, include: expenseInclude });

async function accountsOf(ctx: Ctx) {
  return prisma.glAccount.findMany({
    where: { organizationId: ctx.actor.orgId, active: true },
    select: { id: true, code: true, name: true, description: true },
    orderBy: { code: 'asc' },
  });
}

// ── Showing what was understood ─────────────────────────────────────────────

async function show(ctx: Ctx, e: ExpenseRow, extra: { ignoredInstructions?: boolean } = {}) {
  const ev = await checkExpense(
    prisma,
    ctx.actor.orgId,
    { amountMinor: e.amountMinor, expenseDate: dayString(e.expenseDate), merchant: e.merchant, supplierGstin: e.supplierGstin, glAccountId: e.glAccountId },
    { submitterId: e.submitterId, excludeExpenseId: e.id },
  );
  const conf = (e.fieldConfidence ?? {}) as Record<string, number>;
  const labels: Record<string, string> = { merchant: 'merchant', expenseDate: 'date', amountMinor: 'amount', supplierGstin: 'GSTIN' };
  const unsure = Object.keys(labels).filter((k) => conf[k] !== undefined && conf[k] < LOW_CONFIDENCE).map((k) => labels[k]);
  ctx.say(
    summaryText(e, {
      warnings: ev.violations.map((v) => v.message),
      unsure,
      hasReceipt: e.receipts.length > 0,
      ignoredInstructions: extra.ignoredInstructions,
    }),
  );
}

// ── A receipt photo or PDF ──────────────────────────────────────────────────

async function handleReceipt(ctx: Ctx, attachment: { filename?: string; ref: Record<string, unknown> }) {
  const buf = await getAdapter(ctx.channel).fetchAttachment(attachment.ref);
  let receipt;
  try {
    receipt = await storeReceipt(ctx.actor, buf);
  } catch (e) {
    if (e instanceof HttpError) return void ctx.say(UNSUPPORTED_FILE);
    throw e;
  }
  const processed = await runExtractionForReceipt(receipt, buf, attachment.filename, ctx.actor.memberId, null);

  // A photo sent while an expense is waiting for its receipt (a rule asked for one) is attached to that expense.
  const state = await getState(ctx);
  if (state?.kind === 'AWAITING_CONFIRMATION' && state.expenseId) {
    const waiting = await loadOwned(ctx, state.expenseId);
    if (waiting && waiting.status === 'NEEDS_CONFIRMATION' && waiting.receipts.length === 0) {
      await prisma.$transaction(async (tx) => {
        await tx.receipt.update({ where: { id: receipt.id }, data: { expenseId: waiting.id } });
        await audit(tx, { orgId: ctx.actor.orgId, actorId: ctx.actor.memberId, action: 'receipt.attached', entityType: 'Expense', entityId: waiting.id, after: { receiptId: receipt.id } });
      });
      ctx.say('Receipt attached.');
      const fresh = (await loadOwned(ctx, waiting.id))!;
      return show(ctx, fresh);
    }
  }

  const readable = processed.extractionStatus === 'DONE' && hasAmount(processed.extractedJson);
  if (!readable) {
    await setState(ctx, 'AWAITING_AMOUNT', null, { receiptId: receipt.id });
    return void ctx.say(COULD_NOT_READ);
  }
  const expense = await createFromReceipt(ctx.actor, { receiptId: receipt.id }, { channel: ctx.channel, messageId: ctx.providerMessageId });
  // A new receipt while an earlier one is still unconfirmed: the chat now follows the new one, so say what happens to the old one.
  if (state?.kind === 'AWAITING_CONFIRMATION' && state.expenseId && state.expenseId !== expense.id) {
    const earlier = await loadOwned(ctx, state.expenseId);
    if (earlier && earlier.status === 'NEEDS_CONFIRMATION') ctx.say(EARLIER_DRAFT_WAITING(`${earlier.merchant}, ${inr(earlier.amountMinor)}`));
  }
  await setState(ctx, 'AWAITING_CONFIRMATION', expense.id);
  const flags = ((expense.aiExtractedJson ?? {}) as { flags?: string[] }).flags ?? [];
  await show(ctx, expense, { ignoredInstructions: flags.includes('PROMPT_INJECTION') });
}

function hasAmount(extracted: unknown): boolean {
  const f = (extracted as { fields?: { amountMinor?: number | null } } | null)?.fields;
  return !!f && typeof f.amountMinor === 'number' && f.amountMinor > 0;
}

// ── A text message ──────────────────────────────────────────────────────────

async function handleText(ctx: Ctx, text: string) {
  const reply = parseReply(text);
  if (reply.kind === 'HELP') return void ctx.say(HELP_TEXT);
  if (reply.kind === 'STATUS') {
    const rows = await prisma.expense.findMany({
      where: { organizationId: ctx.actor.orgId, submitterId: ctx.actor.memberId },
      orderBy: [{ createdAt: 'desc' }],
      take: 5,
      select: { merchant: true, amountMinor: true, status: true, expenseDate: true },
    });
    return void ctx.say(statusText(rows));
  }

  const state = await getState(ctx);

  if (state?.kind === 'AWAITING_CONFIRMATION' && state.expenseId) {
    const current = await loadOwned(ctx, state.expenseId);
    if (!current || current.status !== 'NEEDS_CONFIRMATION') {
      await clearState(ctx);
      return void ctx.say('That expense has already been dealt with. Send a receipt photo or describe a new expense.');
    }
    return confirmationReply(ctx, current, reply);
  }

  if (state?.kind === 'AWAITING_AMOUNT') {
    if (reply.kind === 'NO') {
      await clearState(ctx);
      return void ctx.say('Cancelled. Your receipt is saved if you want to use it later.');
    }
    const data = (state.data ?? {}) as { receiptId?: string; merchant?: string | null; purpose?: string | null; expenseDate?: string | null; accountId?: string | null };
    if (reply.kind === 'AMOUNT') return createFromParts(ctx, { ...data, amountMinor: reply.amountMinor });
    // A full description while we were waiting for an amount: take it as the expense.
    return newTextExpense(ctx, text, data.receiptId ?? null);
  }

  if (reply.kind === 'YES' || reply.kind === 'NO' || reply.kind === 'SHOW') return void ctx.say(NOTHING_WAITING);
  if (reply.kind === 'AMOUNT') return void ctx.say(`What was the ${text.trim()} for? Describe it, for example: taxi for a client meeting.`);
  return newTextExpense(ctx, text, null);
}

/** The employee answered while an expense is waiting for their confirmation. */
async function confirmationReply(ctx: Ctx, current: ExpenseRow, reply: ReturnType<typeof parseReply>) {
  switch (reply.kind) {
    case 'YES': {
      const done = await submitExpense(ctx.actor, current);
      await clearState(ctx);
      if (done.status === 'APPROVED') return void ctx.say('Submitted, and approved automatically because it is within company policy.');
      const approver = done.approverId
        ? await prisma.orgMember.findUnique({ where: { id: done.approverId }, include: { user: { select: { name: true } } } })
        : null;
      return void ctx.say(`Submitted. It is waiting for ${approver ? approver.user.name : 'the finance team'} to approve. I will tell you when it is decided.`);
    }
    case 'NO':
      await discardExpense(ctx.actor, current);
      await clearState(ctx);
      return void ctx.say('Cancelled. Your receipt is saved if you want to use it again.');
    case 'SHOW':
      return show(ctx, current);
    case 'AMOUNT':
      return applyCorrection(ctx, current, { field: 'amount', value: String(reply.amountMinor / 100) });
    case 'CORRECTION':
      return applyCorrection(ctx, current, reply);
    default:
      return void ctx.say('I am waiting for you to confirm the expense above. Reply YES to submit it, NO to cancel, or fix a detail (for example: amount 520). To start a new one, reply NO first.');
  }
}

async function applyCorrection(ctx: Ctx, current: ExpenseRow, c: { field: 'amount' | 'merchant' | 'purpose' | 'date' | 'account' | 'paidby'; value: string }) {
  const patch: Record<string, unknown> = {};
  switch (c.field) {
    case 'amount': {
      const m = parseAmount(c.value);
      if (m === null) return void ctx.say('I could not read that amount. Try: amount 520');
      patch.amountMinor = m;
      break;
    }
    case 'merchant':
      if (c.value.length < 2) return void ctx.say('That merchant name is too short.');
      patch.merchant = c.value.slice(0, 120);
      break;
    case 'purpose':
      if (c.value.length < 3) return void ctx.say('Please give a few more words for the purpose.');
      patch.businessPurpose = c.value.slice(0, 300);
      break;
    case 'date': {
      const d = parseDateInput(c.value, todayIn(ctx.timezone));
      if (!d) return void ctx.say('I could not understand that date. Try: yesterday, 28 nov, or 28/11');
      patch.expenseDate = d;
      break;
    }
    case 'paidby': {
      const m = parsePaymentMethod(c.value);
      if (!m) return void ctx.say('Paid by can be: cash, UPI, card, bank transfer or company card.');
      patch.paymentMethod = m;
      break;
    }
    case 'account': {
      const accounts = await accountsOf(ctx);
      const v = c.value.trim().toLowerCase();
      const exact = accounts.find((a) => a.code.toLowerCase() === v);
      const byName = accounts.filter((a) => a.name.toLowerCase().includes(v));
      const found = exact ?? (byName.length === 1 ? byName[0] : null);
      if (!found) return void ctx.say('I could not find that account. Try its code, for example: account 6100');
      patch.glAccountId = found.id;
      break;
    }
  }
  const updated = await editExpense(ctx.actor, current, patch);
  await show(ctx, (await loadOwned(ctx, updated.id))!);
}

// ── Making an expense out of a typed message ────────────────────────────────

async function newTextExpense(ctx: Ctx, text: string, receiptId: string | null) {
  const accounts = await accountsOf(ctx);
  const parsed = await getExtractor().parseText({ text, accounts, timezone: ctx.timezone });
  const accountId = parsed.suggestedAccount ? (accounts.find((a) => a.code === parsed.suggestedAccount!.code)?.id ?? null) : null;
  const parts = {
    receiptId: receiptId ?? undefined,
    merchant: parsed.merchant,
    purpose: parsed.businessPurpose,
    expenseDate: parsed.expenseDate,
    accountId,
    flags: parsed.flags,
    suggestedCode: parsed.suggestedAccount?.code ?? null,
  };
  if (parsed.amountMinor == null) {
    await setState(ctx, 'AWAITING_AMOUNT', null, { ...parts, receiptId: receiptId ?? null });
    return void ctx.say('How much was it? Reply with the amount, for example: 450');
  }
  return createFromParts(ctx, { ...parts, amountMinor: parsed.amountMinor });
}

interface Parts {
  receiptId?: string | null;
  merchant?: string | null;
  purpose?: string | null;
  expenseDate?: string | null;
  accountId?: string | null;
  amountMinor: number;
  flags?: string[];
  suggestedCode?: string | null;
}

async function createFromParts(ctx: Ctx, p: Parts) {
  const source = { channel: ctx.channel, messageId: ctx.providerMessageId };
  const today = todayIn(ctx.timezone);
  let expense: ExpenseRow;
  if (p.receiptId) {
    // The receipt could not be read, so the words are the source of the details; the file stays attached.
    expense = await createFromReceipt(
      ctx.actor,
      {
        receiptId: p.receiptId,
        amountMinor: p.amountMinor,
        ...(p.merchant ? { merchant: p.merchant } : {}),
        ...(p.purpose && p.purpose.length >= 3 ? { businessPurpose: p.purpose } : {}),
        ...(p.expenseDate ? { expenseDate: p.expenseDate } : {}),
        ...(p.accountId ? { glAccountId: p.accountId } : {}),
      } as Parameters<typeof createFromReceipt>[1],
      source,
    );
  } else {
    const purpose = p.purpose && p.purpose.length >= 3 ? p.purpose : 'Business expense';
    expense = await createFromText(
      ctx.actor,
      {
        merchant: p.merchant ?? 'Expense',
        expenseDate: p.expenseDate ?? today,
        amountMinor: p.amountMinor,
        businessPurpose: purpose,
        glAccountId: p.accountId ?? null,
        aiSnapshot: { source: 'text', model: getExtractor().modelName, suggestedAccount: p.suggestedCode ? { code: p.suggestedCode } : null, flags: p.flags ?? [] },
      },
      source,
    );
  }
  await setState(ctx, 'AWAITING_CONFIRMATION', expense.id);
  await show(ctx, expense, { ignoredInstructions: (p.flags ?? []).includes('PROMPT_INJECTION') });
}

