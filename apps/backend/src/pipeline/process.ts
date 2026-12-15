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
import { getAdapter, type MessageChannel, type OutgoingMessage } from '../channels/types';
import { expenseLink } from '../channels/appLink';
import { isTestChatMessage } from '../channels/console';
import { findDuplicates } from '../duplicates';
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
import { recordReplyNotSent } from '../channels/deliveryStatus';
import {
  ACK_TEXT,
  CANCELLED_TEXT,
  COULD_NOT_READ_CLEAR,
  FIELD_PROMPT,
  NOT_FOUND_TEXT,
  PASSWORD_PDF,
  METHOD_TITLE,
  alreadyHandled,
  blockedText,
  cancelQuestion,
  cardMessage,
  correctOrCancel,
  editListMessage,
  expenseRef,
  longDate,
  money,
  parseReplyId,
  submittedText,
  type EditField,
  type ViolationLine,
} from './interactive';
import { audit } from '../audit';
import { parseAmount, parseDateInput, parsePaymentMethod, parseReply, type Reply } from './replyParser';
import {
  COULD_NOT_READ,
  EARLIER_DRAFT_WAITING,
  HELP_TEXT,
  NOTHING_WAITING,
  STATUS_WORDS,
  UNSUPPORTED_FILE,
  UNSUPPORTED_MESSAGE,
  statusText,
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
  /** Say something that may have buttons or a list. Channels without them get the text version. */
  out: (message: OutgoingMessage) => void;
  /** Send what has been said so far, now (used for the quick "receipt received" acknowledgement). */
  flush: () => Promise<void>;
  /** The channel shows reply buttons and lists (WhatsApp). */
  interactive: boolean;
  /** Which try this is. A retry must not repeat the acknowledgement. */
  attempt: number;
}

type Attachment = { mimeType?: string | null; filename?: string | null; ref?: Record<string, unknown>; reply?: { id: string; title?: string | null } };
type Correction = { field: 'amount' | 'merchant' | 'purpose' | 'date' | 'account' | 'paidby' | 'gst' | 'invoice'; value: string };

/** Runs one stored message through the pipeline. Returns what was said. Throws only for unexpected failures (the worker retries). */
export async function processMessage(id: string): Promise<string[]> {
  const msg = await prisma.inboundMessage.findUniqueOrThrow({ where: { id } });
  const replies: string[] = [];
  const pending: OutgoingMessage[] = [];
  const adapter = getAdapter(msg.channel);
  // The console simulator shows buttons only for messages from the in-app test chat; the older text simulator stays plain text.
  const interactive = Boolean(adapter.interactive && adapter.sendInteractive && (msg.channel !== 'CONSOLE' || isTestChatMessage(msg.providerMessageId)));

  const member = msg.memberId
    ? await prisma.orgMember.findFirst({
        where: { id: msg.memberId, organizationId: msg.organizationId ?? undefined, active: true },
        include: { organization: { select: { timezone: true } } },
      })
    : null;

  // What was said is kept as text (for the record and the simulator); what is SENT depends on the channel.
  const out = (m: OutgoingMessage) => {
    replies.push(m.kind === 'text' ? m.text : interactive ? m.text : m.fallbackText);
    pending.push(m);
  };
  const say = (t: string) => out({ kind: 'text', text: t });

  const deliver = async (m: OutgoingMessage) => {
    if (!member || !msg.externalId) return;
    try {
      if (m.kind === 'text') await adapter.send(msg.externalId, m.text);
      else if (interactive) await adapter.sendInteractive!(msg.externalId, m);
      else await adapter.send(msg.externalId, m.fallbackText);
    } catch (e) {
      // The reply text stays stored (it is what we tried to say) but it did NOT arrive: say so in the audit log.
      console.warn(`[pipeline] could not send a reply on ${msg.channel}`);
      await recordReplyNotSent(member.organizationId, member.id, msg.id, msg.channel, e instanceof Error ? e.message : 'send failed');
    }
  };
  const flush = async () => {
    while (pending.length) await deliver(pending.shift()!);
  };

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
      out,
      flush,
      interactive,
      attempt: msg.attempts,
    };
    try {
      await route(ctx, msg.text, msg.attachmentRef as Attachment | null);
    } catch (e) {
      // A refusal from the rules (for example "date in the future") is something to tell the employee, not an outage.
      if (e instanceof HttpError && e.status < 500) say(friendly(e));
      else throw e;
    }
  }

  await prisma.inboundMessage.update({ where: { id }, data: { replies } });
  await flush();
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

async function route(ctx: Ctx, text: string | null, attachment: Attachment | null) {
  if (attachment?.reply) return handleReply(ctx, attachment.reply);
  if (attachment?.ref) return handleReceipt(ctx, { filename: attachment.filename ?? undefined, ref: attachment.ref });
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

async function show(ctx: Ctx, e: ExpenseRow, extra: { ignoredInstructions?: boolean; intro?: string } = {}) {
  const ev = await checkExpense(
    prisma,
    ctx.actor.orgId,
    { amountMinor: e.amountMinor, expenseDate: dayString(e.expenseDate), merchant: e.merchant, supplierGstin: e.supplierGstin, glAccountId: e.glAccountId },
    { submitterId: e.submitterId, excludeExpenseId: e.id },
  );
  const conf = (e.fieldConfidence ?? {}) as Record<string, number>;
  const labels: Record<string, string> = { merchant: 'merchant', expenseDate: 'date', amountMinor: 'amount', supplierGstin: 'GSTIN' };
  const unsure = Object.keys(labels).filter((k) => conf[k] !== undefined && conf[k] < LOW_CONFIDENCE).map((k) => labels[k]);
  const warnings = ev.violations.map((v) => v.message);

  // The employee's own earlier claims that look the same (same file, same invoice, or same merchant, amount and date).
  const dups = await findDuplicates({
    orgId: ctx.actor.orgId,
    expenseId: e.id,
    submitterId: e.submitterId,
    receiptSha256: e.receipts[0]?.sha256 ?? null,
    supplierGstin: e.supplierGstin,
    invoiceNumber: e.invoiceNumber,
    merchant: e.merchant,
    amountMinor: e.amountMinor,
    expenseDate: dayString(e.expenseDate),
  });
  for (const d of dups.filter((x) => x.sameSubmitter).slice(0, 2)) {
    warnings.push(`This looks like an expense you already have (${expenseRef(d.expenseId)}: ${d.merchant}, ${inr(d.amountMinor)}, ${STATUS_WORDS[d.status] ?? d.status}).`);
  }

  const flags = ((e.aiExtractedJson ?? {}) as { flags?: string[] }).flags ?? [];
  ctx.out(
    cardMessage(e, {
      warnings,
      unsure,
      hasReceipt: e.receipts.length > 0,
      ignoredInstructions: extra.ignoredInstructions,
      intro: extra.intro,
      invalidGstin: flags.includes('INVALID_GSTIN'),
    }),
  );
}

// ── A receipt photo or PDF ──────────────────────────────────────────────────

async function handleReceipt(ctx: Ctx, attachment: { filename?: string; ref: Record<string, unknown> }) {
  // Tell the employee at once that it arrived (the reading takes a few seconds). Only on the first try: a retry stays quiet.
  if (ctx.interactive && ctx.attempt <= 1) {
    ctx.say(ACK_TEXT);
    await ctx.flush();
  }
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
      if (ctx.actor.role === 'MANAGER') return confirmDraft(ctx, fresh, { automatic: true });
      return show(ctx, fresh);
    }
  }

  const readable = processed.extractionStatus === 'DONE' && hasAmount(processed.extractedJson);
  if (!readable) {
    await setState(ctx, 'AWAITING_AMOUNT', null, { receiptId: receipt.id });
    const failure = (processed.extractedJson as { failure?: string } | null)?.failure;
    return void ctx.say(failure === 'PASSWORD_PROTECTED' ? PASSWORD_PDF : ctx.interactive ? COULD_NOT_READ_CLEAR : COULD_NOT_READ);
  }
  const expense = await createFromReceipt(ctx.actor, { receiptId: receipt.id }, { channel: ctx.channel, messageId: ctx.providerMessageId });
  // A new receipt while an earlier one is still unconfirmed: the chat now follows the new one, so say what happens to the old one.
  if (state?.kind === 'AWAITING_CONFIRMATION' && state.expenseId && state.expenseId !== expense.id) {
    const earlier = await loadOwned(ctx, state.expenseId);
    if (earlier && earlier.status === 'NEEDS_CONFIRMATION') ctx.say(EARLIER_DRAFT_WAITING(`${earlier.merchant}, ${inr(earlier.amountMinor)}`));
  }
  if (expense.status === 'APPROVED') {
    await clearState(ctx);
    return announceSubmission(ctx, expense);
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
  // If the employee picked a detail to change, whatever they type next is the new value (even a word like "hello").
  const editing = await getState(ctx);
  const editField = (editing?.data as { editing?: EditField } | null)?.editing;
  if (editing?.kind === 'AWAITING_CONFIRMATION' && editing.expenseId && editField) return handleEditValue(ctx, editing.expenseId, editField, text);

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
      // The draft was submitted, cancelled or deleted somewhere else (the app, an old button). The chat was still pointing
      // at it. A command about it gets the explanation; anything else is a NEW message and is handled as one.
      await clearState(ctx);
      if (reply.kind === 'YES' || reply.kind === 'NO' || reply.kind === 'SHOW' || reply.kind === 'EDIT') {
        return void ctx.say('That expense has already been dealt with. Send a receipt photo or describe a new expense.');
      }
    } else {
      return confirmationReply(ctx, current, reply);
    }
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
async function confirmationReply(ctx: Ctx, current: ExpenseRow, reply: Reply) {
  switch (reply.kind) {
    case 'YES':
      return confirmDraft(ctx, current);
    case 'EDIT':
      return void ctx.out(editListMessage(current.id));
    case 'NO':
      await discardExpense(ctx.actor, current);
      await clearState(ctx);
      return void ctx.say('Cancelled. Your receipt is saved if you want to use it again.');
    case 'SHOW':
      return show(ctx, current);
    case 'AMOUNT':
      return void (await applyCorrection(ctx, current, { field: 'amount', value: String(reply.amountMinor / 100) }));
    case 'CORRECTION':
      return void (await applyCorrection(ctx, current, reply));
    default:
      return void ctx.say('I am waiting for you to confirm the expense above. Reply YES to submit it, NO to cancel, or fix a detail (for example: amount 520). To start a new one, reply NO first.');
  }
}

async function buildPatch(ctx: Ctx, c: Correction): Promise<{ patch: Record<string, unknown>; changed: string } | { error: string }> {
  const patch: Record<string, unknown> = {};
  switch (c.field) {
    case 'amount': {
      const m = parseAmount(c.value);
      if (m === null) return { error: 'I could not read that amount. Try: 520' };
      patch.amountMinor = m;
      return { patch, changed: `The amount has been updated to ${money(m)}.` };
    }
    case 'merchant':
      if (c.value.length < 2) return { error: 'That merchant name is too short.' };
      patch.merchant = c.value.slice(0, 120);
      return { patch, changed: `The merchant has been updated to ${patch.merchant}.` };
    case 'purpose':
      if (c.value.length < 3) return { error: 'Please give a few more words for the purpose.' };
      patch.businessPurpose = c.value.slice(0, 300);
      return { patch, changed: `The business purpose has been updated to ${patch.businessPurpose}.` };
    case 'date': {
      const d = parseDateInput(c.value, todayIn(ctx.timezone));
      if (!d) return { error: 'I could not understand that date. Try: yesterday, 28 nov, or 28/11' };
      patch.expenseDate = d;
      return { patch, changed: `The expense date has been updated to ${longDate(d)}.` };
    }
    case 'paidby': {
      const m = parsePaymentMethod(c.value);
      if (!m) return { error: 'Paid by can be: cash, UPI, card, bank transfer or company card.' };
      patch.paymentMethod = m;
      return { patch, changed: `The payment method has been updated to ${METHOD_TITLE[m] ?? m}.` };
    }
    case 'gst': {
      const zero = /^[0₹rs. ]*0+(\.0+)?\s*$/i.test(c.value.trim());
      const m = zero ? 0 : parseAmount(c.value);
      if (m === null) return { error: 'I could not read that GST amount. Try: 40, or 0 if there is no GST.' };
      patch.taxTotalMinor = m;
      return { patch, changed: `The GST amount has been updated to ${money(m)}.` };
    }
    case 'invoice': {
      const v = c.value.trim().slice(0, 40);
      if (v.length < 1) return { error: 'Please enter the invoice number.' };
      patch.invoiceNumber = v;
      return { patch, changed: `The invoice number has been updated to ${v}.` };
    }
    case 'account': {
      const accounts = await accountsOf(ctx);
      const v = c.value.trim().toLowerCase();
      const exact = accounts.find((a) => a.code.toLowerCase() === v);
      const byName = accounts.filter((a) => a.name.toLowerCase().includes(v));
      const found = exact ?? (byName.length === 1 ? byName[0] : null);
      if (!found) return { error: 'I could not find that account. Try its code, for example: account 6100' };
      patch.glAccountId = found.id;
      return { patch, changed: `The category has been updated to ${found.name}.` };
    }
  }
}

/** Applies one correction. Returns false (and says why) when the value was not usable, so the caller can ask again. */
async function applyCorrection(ctx: Ctx, current: ExpenseRow, c: Correction): Promise<boolean> {
  const built = await buildPatch(ctx, c);
  if ('error' in built) {
    ctx.say(built.error);
    return false;
  }
  const updated = await editExpense(ctx.actor, current, built.patch);
  const fresh = (await loadOwned(ctx, updated.id))!;
  if (fresh.status !== 'NEEDS_CONFIRMATION') {
    // Answering an approver's question: the app's rules send the expense straight back to the approver.
    ctx.say(`${built.changed} It has been sent back to the approver.`);
    return true;
  }
  await show(ctx, fresh, { intro: ctx.interactive ? `${built.changed} Please review the revised expense.` : undefined });
  return true;
}

// ── Buttons and list rows ───────────────────────────────────────────────────

const clearStateFor = (ctx: Ctx, expenseId: string) =>
  prisma.conversationState.deleteMany({ where: { memberId: ctx.actor.memberId, channel: ctx.channel, expenseId } });

/** The employee tapped a button or picked a list row. The id is ours or it is ignored; the expense is looked up for THIS employee only. */
async function handleReply(ctx: Ctx, reply: { id: string; title?: string | null }) {
  const p = parseReplyId(reply.id);
  if (!p) return void ctx.say(UNSUPPORTED_MESSAGE);
  const e = await loadOwned(ctx, p.expenseId); // scoped to this employee and organisation: someone else's id finds nothing
  if (!e) return void ctx.say(NOT_FOUND_TEXT);
  const askingAnswer = e.status === 'NEEDS_CLARIFICATION' && (p.action === 'ed' || p.action === 'ef');
  if (e.status !== 'NEEDS_CONFIRMATION' && !askingAnswer) return void ctx.say(alreadyHandled(e.status));

  switch (p.action) {
    case 'cf':
      return confirmDraft(ctx, e);
    case 'ed':
      await setState(ctx, 'AWAITING_CONFIRMATION', e.id, null);
      return void ctx.out(editListMessage(e.id));
    case 'ef':
      return askForField(ctx, e, p.field);
    case 'ca':
      return void ctx.out(cancelQuestion(e.id));
    case 'kp':
      await setState(ctx, 'AWAITING_CONFIRMATION', e.id, null);
      ctx.say('Okay, I have kept your expense draft.');
      return show(ctx, e);
    case 'xc':
      await discardExpense(ctx.actor, e);
      await clearStateFor(ctx, e.id);
      return void ctx.say(CANCELLED_TEXT);
  }
}

async function askForField(ctx: Ctx, e: ExpenseRow, field: EditField) {
  await setState(ctx, 'AWAITING_CONFIRMATION', e.id, { editing: field });
  if (field !== 'category') return void ctx.say(FIELD_PROMPT[field]);
  const accounts = await accountsOf(ctx);
  const options = accounts.slice(0, 12).map((a) => `${a.name} (${a.code})`).join(', ');
  ctx.say(`${FIELD_PROMPT.category}${options ? ` Options: ${options}.` : ''}`);
}

const FIELD_TO_CORRECTION: Record<EditField, Correction['field']> = {
  merchant: 'merchant',
  date: 'date',
  amount: 'amount',
  gst: 'gst',
  category: 'account',
  payment: 'paidby',
  purpose: 'purpose',
  invoice: 'invoice',
};

/** The next message after "Edit details, <field>" is the new value for that field of THAT draft. */
async function handleEditValue(ctx: Ctx, expenseId: string, field: EditField, text: string) {
  const current = await loadOwned(ctx, expenseId);
  const open = current && (current.status === 'NEEDS_CONFIRMATION' || current.status === 'NEEDS_CLARIFICATION');
  if (!current || !open) {
    await clearStateFor(ctx, expenseId);
    return void ctx.say(current ? alreadyHandled(current.status) : NOT_FOUND_TEXT);
  }
  if (['back', 'stop', 'never mind'].includes(text.trim().toLowerCase())) {
    await setState(ctx, 'AWAITING_CONFIRMATION', current.id, null);
    return show(ctx, current);
  }
  const ok = await applyCorrection(ctx, current, { field: FIELD_TO_CORRECTION[field], value: text.trim() });
  if (ok) await setState(ctx, 'AWAITING_CONFIRMATION', current.id, null); // the question is answered; the next message is a normal one
}

// ── Confirm ─────────────────────────────────────────────────────────────────

/** Submits the draft (company rules and approval routing are the same code as the app) and says what happened, truthfully. */
async function confirmDraft(ctx: Ctx, current: ExpenseRow, options?: { automatic: boolean }) {
  let done: ExpenseRow;
  try {
    done = await submitExpense(ctx.actor, current, options);
  } catch (e) {
    // Never a success message when it did not succeed. On WhatsApp the employee is offered the way out right here.
    if (ctx.interactive && e instanceof HttpError && e.status < 500) {
      const v = ((e.details as { violations?: { message: string; code?: string; severity?: string }[] } | undefined)?.violations ?? []).map((x) => ({ code: x.code ?? '', severity: x.severity ?? 'BLOCK', message: x.message }));
      const text = v.length ? blockedText(v) : `I could not submit that: ${friendly(e)}\nYou can correct the details or cancel the draft.`;
      return void ctx.out(correctOrCancel(current.id, text));
    }
    throw e;
  }
  await clearStateFor(ctx, current.id);
  return announceSubmission(ctx, done);
}

async function announceSubmission(ctx: Ctx, done: ExpenseRow) {
  const approver = done.approverId
    ? await prisma.orgMember.findUnique({ where: { id: done.approverId }, select: { role: true, user: { select: { name: true } } } })
    : null;

  if (!ctx.interactive) {
    if (done.status === 'APPROVED') return void ctx.say('Submitted and approved automatically.');
    return void ctx.say(`Submitted. It is waiting for ${approver ? approver.user.name : 'the finance team'} to approve. I will tell you when it is decided.`);
  }

  const rows = await prisma.policyViolation.findMany({ where: { organizationId: ctx.actor.orgId, expenseId: done.id }, select: { code: true, severity: true, message: true, ruleSnapshot: true } });
  const violations: ViolationLine[] = rows.map((r) => ({
    code: r.code,
    severity: r.severity,
    message: r.message,
    limitMinor: r.code.startsWith('PER_EXPENSE_LIMIT') ? ((r.ruleSnapshot as { params?: { maxAmountMinor?: number } } | null)?.params?.maxAmountMinor ?? null) : null,
  }));
  const waitingLabel = approver?.role === 'MANAGER' ? 'Pending manager approval' : 'Pending finance approval';
  ctx.say(
    submittedText({
      ref: expenseRef(done.id),
      amountMinor: done.amountMinor,
      categoryName: done.glAccount?.name ?? null,
      status: done.status,
      waitingLabel,
      violations,
      link: expenseLink(done.id),
    }),
  );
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
  if (expense.status === 'APPROVED') {
    await clearState(ctx);
    return announceSubmission(ctx, expense);
  }
  await setState(ctx, 'AWAITING_CONFIRMATION', expense.id);
  await show(ctx, expense, { ignoredInstructions: (p.flags ?? []).includes('PROMPT_INJECTION') });
}

