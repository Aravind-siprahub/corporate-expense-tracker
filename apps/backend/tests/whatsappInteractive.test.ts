// The interactive WhatsApp conversation: acknowledgement, a confirmation card with real reply buttons, Confirm / Edit /
// Cancel, policy answers, approval notices, and everything that can go wrong.
//
// ALL OF THIS IS SIMULATED. Meta is replaced by a mock that records every outgoing request and refuses any other network
// call, and incoming messages are signed webhook events made here. Nothing is sent to Meta and nothing here is a real
// WhatsApp message. Logins come from the real register endpoint (no minted tokens).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'crypto';
import { startApp, type Ctx, type TestUser } from './helpers';
import { buildInteractive, createWhatsAppAdapter, normalizeWhatsAppPayload, whatsappAdapter } from '../src/channels/whatsapp';
import { registerAdapter } from '../src/channels/types';
import { processMessage } from '../src/pipeline/process';
import { notifyChat, notifyExpense } from '../src/channels/notify';
import { resetSendBreaker, sendPauseRemaining } from '../src/channels/sendBreaker';
import { clarificationMessage, expenseRef, fieldReplyId, parseReplyId, replyId } from '../src/pipeline/interactive';
import { receiptToModelImages } from '../src/ai/receiptImages';

const SECRET = 'test-app-secret';
const sign = (body: string) => `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
const phone = () => `91${Math.floor(7e9 + Math.random() * 2e9)}`;
const wrap = (messages: unknown[]) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: '1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', messages } }] }],
});
const wrapStatuses = (statuses: unknown[]) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: '1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', statuses } }] }],
});
const mid = () => `wamid.${randomBytes(8).toString('hex')}`;
const textMsg = (from: string, body: string, id = mid()) => ({ id, from, type: 'text', text: { body } });
const imageMsg = (from: string, mediaId: string, mime = 'image/png', id = mid()) => ({ id, from, type: 'image', image: { id: mediaId, mime_type: mime } });
const docMsg = (from: string, mediaId: string, mime = 'application/pdf', id = mid()) => ({ id, from, type: 'document', document: { id: mediaId, mime_type: mime, filename: 'invoice.pdf' } });
const buttonMsg = (from: string, replyId_: string, title = 'x', id = mid()) => ({ id, from, type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: replyId_, title } } });
const listMsg = (from: string, replyId_: string, title = 'x', id = mid()) => ({ id, from, type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: replyId_, title } } });

const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** The fake reader takes its answer from a line in the file: this makes a receipt "say" what the test wants. */
const receiptJson = (o: { merchant: string; amountMinor: number; invoice?: string; tax?: number | null; code?: string; payment?: string; gstin?: string | null; flags?: string[] }) =>
  'FAKE_RECEIPT_JSON:' +
  JSON.stringify({
    fields: {
      merchant: o.merchant,
      expenseDate: yesterday,
      amountMinor: o.amountMinor,
      currency: 'INR',
      supplierGstin: o.gstin ?? null,
      invoiceNumber: o.invoice ?? null,
      paymentMethod: o.payment ?? 'CARD',
      taxCgstMinor: null,
      taxSgstMinor: null,
      taxIgstMinor: null,
      taxTotalMinor: o.tax ?? null,
    },
    fieldConfidence: { merchant: 0.95, expenseDate: 0.95, amountMinor: 0.95, currency: 1, supplierGstin: 0.9, invoiceNumber: 0.9, paymentMethod: 0.9, taxCgstMinor: 0, taxSgstMinor: 0, taxIgstMinor: 0, taxTotalMinor: 0.9 },
    overallConfidence: 0.92,
    suggestedAccount: { code: o.code ?? '6200', reason: 'test', confidence: 0.9 },
    flags: o.flags ?? [],
  });
const png = (marker: string) => Buffer.concat([PNG_HEAD, Buffer.from(`\n${marker}\n${randomBytes(4).toString('hex')}`)]);
const pdf = (marker: string) => Buffer.from(`%PDF-1.4\n${marker}\n%%EOF`);

/**
 * A VALID one-page PDF whose only content is a picture, with no text layer: what a scanned receipt is. `note` goes into a
 * PDF comment line, which readers ignore, so the fake AI can be told what the receipt "says".
 */
async function imagePdf(note = ''): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  const jpg = await sharp({ create: { width: 300, height: 400, channels: 3, background: '#eeeeee' } }).jpeg().toBuffer();
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let pos = 0;
  const push = (b: Buffer | string) => {
    const x = Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1');
    parts.push(x);
    pos += x.length;
  };
  push(`%PDF-1.4\n${note ? `%${note.replace(/\r?\n/g, ' ')}\n` : ''}`);
  offsets[1] = pos; push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  offsets[2] = pos; push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  offsets[3] = pos; push('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n');
  offsets[4] = pos; push(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width 300 /Height 400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`); push(jpg); push('\nendstream\nendobj\n');
  const content = 'q 300 0 0 400 0 0 cm /Im0 Do Q';
  offsets[5] = pos; push(`5 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
  const xref = pos;
  push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((n) => `${String(offsets[n]).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}

// ── Pure pieces: no database, no network ────────────────────────────────────

describe('interactive replies and payloads', () => {
  const eid = 'ckabcdefghijklmnopqrstuv1';
  it('turns a button tap and a list pick into replies, and drops ids that are not ours', () => {
    const out = normalizeWhatsAppPayload(
      wrap([
        buttonMsg('919000000001', `cf:${eid}`, 'Confirm expense'),
        listMsg('919000000001', `ef:amount:${eid}`, 'Amount'),
        buttonMsg('919000000001', 'zz:not-ours'),
        buttonMsg('919000000001', 'cf:'), // too short to be one of ours: dropped by the webhook
        { id: mid(), from: '919000000001', type: 'interactive', interactive: { type: 'nfm_reply' } },
      ]),
    );
    assert.deepEqual(out.map((m) => m.reply?.id ?? null), [`cf:${eid}`, `ef:amount:${eid}`, 'zz:not-ours', null, null]);
    // the pattern accepts ids that look like ours; what they MEAN is decided by parseReplyId, which is stricter
    assert.equal(parseReplyId('zz:not-ours'), null);
    assert.equal(parseReplyId('cf:'), null);
    assert.equal(parseReplyId('cf:../../etc/passwd'), null);
    assert.equal(parseReplyId(`ef:bogus:${eid}`), null);
    assert.deepEqual(parseReplyId(`cf:${eid}`), { action: 'cf', expenseId: eid });
    assert.deepEqual(parseReplyId(`ef:amount:${eid}`), { action: 'ef', field: 'amount', expenseId: eid });
    assert.equal(parseReplyId(replyId('xc', eid))?.action, 'xc');
    assert.equal(parseReplyId(fieldReplyId('gst', eid))?.action, 'ef');
  });

  it('builds the Cloud API payload for three reply buttons, with WhatsApp\'s limits applied', () => {
    const p: any = buildInteractive({
      kind: 'buttons',
      text: 'x'.repeat(2000),
      buttons: [
        { id: `cf:${eid}`, title: 'Confirm expense' },
        { id: `ed:${eid}`, title: 'Edit details' },
        { id: `ca:${eid}`, title: 'A button title that is far too long' },
      ],
      fallbackText: 'f',
    });
    assert.equal(p.type, 'interactive');
    assert.equal(p.interactive.type, 'button');
    assert.equal(p.interactive.body.text.length, 1024);
    assert.deepEqual(p.interactive.action.buttons.map((b: any) => b.type), ['reply', 'reply', 'reply']);
    assert.equal(p.interactive.action.buttons[0].reply.id, `cf:${eid}`);
    assert.ok(p.interactive.action.buttons[2].reply.title.length <= 20);
    assert.throws(() => buildInteractive({ kind: 'buttons', text: 't', buttons: [], fallbackText: 'f' }), /1 to 3/);
    assert.throws(
      () => buildInteractive({ kind: 'buttons', text: 't', buttons: [1, 2, 3, 4].map((n) => ({ id: `cf:${eid}${n}`, title: 'b' })), fallbackText: 'f' }),
      /1 to 3/,
    );
  });

  it('builds the Cloud API payload for a list of up to ten rows', () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({ id: `ef:amount:${eid}`, title: `Row number ${i} with a long title`, description: 'd' }));
    const p: any = buildInteractive({ kind: 'list', text: 'Which?', buttonLabel: 'Choose a detail now please', rows, fallbackText: 'f' });
    assert.equal(p.interactive.type, 'list');
    assert.ok(p.interactive.action.button.length <= 20);
    assert.equal(p.interactive.action.sections[0].rows.length, 8);
    assert.ok(p.interactive.action.sections[0].rows.every((r: any) => r.title.length <= 24));
    assert.throws(() => buildInteractive({ kind: 'list', text: 't', buttonLabel: 'b', rows: [], fallbackText: 'f' }), /1 to 10/);
  });

  it('shows a scanned PDF (a picture with no text) to the reader as an image page', async () => {
    const pages = await receiptToModelImages(await imagePdf(), 'application/pdf');
    assert.equal(pages.length, 1);
    assert.equal(pages[0][0], 0xff, 'the page was drawn as a JPEG picture');
  });
});

// ── The conversation ─────────────────────────────────────────────────────────

describe('the interactive WhatsApp conversation (mocked Meta, simulated signed webhooks)', () => {
  let t: Ctx;
  let fin: TestUser, mgr: TestUser, emp: TestUser, emp2: TestUser, other: TestUser;
  let empNo = '', emp2No = '', mgrNo = '', otherNo = '';
  const sent: { to: string; body: any; id: string }[] = [];
  const media = new Map<string, { mime: string; bytes: Buffer }>();
  let failSends = false;
  let n = 0;
  let travelId = '';

  const open = async () => undefined;
  const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    if (init?.method === 'POST' && url.endsWith('/messages')) {
      if (failSends) return new Response(JSON.stringify({ error: { code: 131031 } }), { status: 400 });
      const body = JSON.parse(String(init.body));
      const id = `wamid.OUT${++n}`;
      sent.push({ to: body.to, body, id });
      return Response.json({ messages: [{ id }] });
    }
    if (url.startsWith('https://graph.facebook.com/')) {
      const mediaId = url.split('/').pop()!;
      const m = media.get(mediaId);
      if (!m) return new Response('{}', { status: 404 });
      return Response.json({ url: `https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=${mediaId}`, mime_type: m.mime, file_size: m.bytes.length });
    }
    if (url.startsWith('https://lookaside.fbsbx.com/')) {
      const m = media.get(new URL(url).searchParams.get('mid')!);
      return m ? new Response(m.bytes) : new Response('', { status: 404 });
    }
    throw new Error(`The test refuses any other network call: ${url}`);
  };

  const post = async (payload: unknown) => {
    const body = JSON.stringify(payload);
    const res = await fetch(`${t.baseUrl}/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body) }, body });
    return res.status;
  };
  /** A message arrives (signed webhook), the pipeline runs, and we return what was said and everything sent to Meta. */
  const incoming = async (msg: { id: string; [key: string]: unknown }) => {
    assert.equal(await post(wrap([msg])), 200);
    const row = await t.prisma.inboundMessage.findFirst({ where: { channel: 'WHATSAPP', providerMessageId: msg.id } });
    const from = sent.length;
    const said: string[] = row.memberId ? await processMessage(row.id) : [];
    // Only what went back to the person who wrote. (Confirming also notifies their approver on the approver's own
    // WhatsApp; that is checked separately, and must not be mistaken for the employee's reply.)
    const out = sent.slice(from).filter((m) => m.to === String(msg.from));
    return { row, said, out };
  };
  const addReceipt = (mime: string, bytes: Buffer) => {
    const id = String(Math.floor(1e9 + Math.random() * 9e9));
    media.set(id, { mime, bytes });
    return id;
  };
  const sendReceipt = (from: string, o: Parameters<typeof receiptJson>[0]) => incoming(imageMsg(from, addReceipt('image/png', png(receiptJson(o)))));
  const buttons = (m: { body: any }) => (m.body.interactive?.action?.buttons ?? []).map((b: any) => ({ id: b.reply.id, title: b.reply.title }));
  const lastExpense = (u: TestUser) => t.prisma.expense.findFirst({ where: { submitterId: u.memberId }, orderBy: { createdAt: 'desc' } });
  const detail = async (u: TestUser, id: string) => (await t.call('GET', `/corp/expenses/${id}`, u.token)).body;
  const audits = (orgId: string | undefined, action: string, entityId?: string) => t.prisma.auditLog.findMany({ where: { organizationId: orgId, action, ...(entityId ? { entityId } : {}) } });
  const clearRules = async () => {
    for (const p of (await t.call('GET', '/corp/policies', fin.token)).body.filter((x: any) => x.active)) await t.call('PATCH', `/corp/policies/${p.id}`, fin.token, { active: false });
  };
  const link = async (u: TestUser, from: string) => {
    const c = await t.call('POST', '/corp/channels/link-code', u.token, { channel: 'WHATSAPP' });
    assert.equal(await post(wrap([textMsg(from, c.body.whatsapp.message)])), 200);
  };

  before(async () => {
    process.env.WHATSAPP_APP_SECRET = SECRET;
    process.env.WHATSAPP_ACCESS_TOKEN = 'test-token'; // makes the chat notices "ready"; the mock below is what they reach
    process.env.AI_PROVIDER = 'fake';
    delete process.env.WEB_URL;
    registerAdapter(createWhatsAppAdapter(() => ({ accessToken: 'test-token', phoneNumberId: '123456789012345', graphVersion: 'v25.0' }), fakeFetch, open));
    t = await startApp();
    [fin, mgr, emp, emp2, other] = await Promise.all(['IFin', 'IMgr', 'IEmp', 'IEmp2', 'IOther'].map((x) => t.register(x)));
    await t.createOrg(fin, 'Interactive Co');
    await t.addMember(fin, mgr, 'MANAGER');
    await t.addMember(fin, emp, 'EMPLOYEE', mgr.memberId);
    await t.addMember(fin, emp2, 'EMPLOYEE', mgr.memberId);
    await t.createOrg(other, 'Other Interactive Co');
    const travel = await t.call('POST', '/corp/accounts', fin.token, { code: '6100', name: 'Travel', description: 'Taxi, cab, flights' });
    travelId = travel.body.id;
    await t.call('POST', '/corp/accounts', fin.token, { code: '6200', name: 'Meals & Entertainment', description: 'Restaurants, lunch, dinner' });
    [empNo, emp2No, mgrNo, otherNo] = [phone(), phone(), phone(), phone()];
    await link(emp, empNo);
    await link(emp2, emp2No);
    await link(mgr, mgrNo);
    await link(other, otherNo);
  });
  after(async () => {
    registerAdapter(whatsappAdapter);
    resetSendBreaker();
    delete process.env.WHATSAPP_APP_SECRET;
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    const orgs = [fin.orgId, other.orgId];
    await t.prisma.inboundMessage.deleteMany({ where: { organizationId: { in: orgs } } });
    await t.prisma.conversationState.deleteMany({ where: { organizationId: { in: orgs } } });
    await t.close();
  });

  // 1 ────────────────────────────────────────────────────────────────────────
  it('a receipt photo is acknowledged first, then shown as a card with real values and three reply buttons', async () => {
    const { out, said } = await sendReceipt(empNo, { merchant: 'ABC Restaurant', amountMinor: 84000, invoice: 'INV-1042', tax: 4000, code: '6200' });
    assert.equal(out[0].body.type, 'text');
    assert.equal(out[0].body.text.body, 'Receipt received. Extracting your expense details...');
    const card = out[1];
    assert.equal(card.body.type, 'interactive');
    assert.equal(card.body.interactive.type, 'button');
    const text: string = card.body.interactive.body.text;
    for (const line of [
      'Expense details extracted',
      'Merchant: ABC Restaurant',
      'Invoice number: INV-1042',
      'Amount: ₹840.00',
      'GST: ₹40.00',
      'Payment method: Card',
      'Category: Meals & Entertainment',
      'Please review and confirm your expense.',
    ]) {
      assert.ok(text.includes(line), `the card says "${line}"`);
    }
    assert.match(text, /Date: \d{1,2} [A-Z][a-z]+ \d{4}/);
    const e = await lastExpense(emp);
    assert.equal(e.status, 'NEEDS_CONFIRMATION', 'nothing is submitted until the employee confirms');
    assert.equal(e.sourceChannel, 'WHATSAPP');
    assert.deepEqual(buttons(card), [
      { id: `cf:${e.id}`, title: 'Confirm expense' },
      { id: `ed:${e.id}`, title: 'Edit details' },
      { id: `ca:${e.id}`, title: 'Cancel' },
    ]);
    assert.equal(said[0], 'Receipt received. Extracting your expense details...');
    // the receipt was downloaded from Meta's media host and stored encrypted
    const receipt = await t.prisma.receipt.findFirst({ where: { expenseId: e.id } });
    assert.ok(receipt, 'the receipt is attached to the draft');
    if (process.env.RECEIPT_ENCRYPTION_KEY) {
      const st: any = await import('../src/storage.js');
      const raw: Buffer = await (st.default ?? st).createBaseStorage().getBuffer(receipt.storageKey);
      assert.equal(raw.subarray(0, 4).toString('latin1'), 'RCP1', 'stored encrypted');
    }
  });

  it('a retry of the same message does not repeat the acknowledgement', async () => {
    const msg = imageMsg(empNo, addReceipt('image/png', png(receiptJson({ merchant: 'Retry Cafe', amountMinor: 30000 }))));
    assert.equal(await post(wrap([msg])), 200);
    const row = await t.prisma.inboundMessage.findFirst({ where: { providerMessageId: msg.id } });
    await t.prisma.inboundMessage.update({ where: { id: row.id }, data: { attempts: 2 } });
    const from = sent.length;
    await processMessage(row.id);
    const out = sent.slice(from);
    // (the earlier ABC Restaurant draft is still unconfirmed, so the employee is also told about it)
    assert.ok(!out.some((m) => m.body.type === 'text' && m.body.text.body.startsWith('Receipt received.')), 'no second acknowledgement');
    assert.ok(out.some((m) => m.body.type === 'interactive'), 'the card is sent');
    await t.call('DELETE', `/corp/expenses/${(await lastExpense(emp)).id}`, emp.token);
  });

  // 2 ────────────────────────────────────────────────────────────────────────
  let confirmedId = '';
  it('Confirm expense submits exactly that draft and answers with the real result', async () => {
    const e = await lastExpense(emp);
    // (the retry test removed its draft, so the newest one is ABC Restaurant)
    assert.equal(e.merchant, 'ABC Restaurant');
    const { out } = await incoming(buttonMsg(empNo, `cf:${e.id}`, 'Confirm expense'));
    const text: string = out[0].body.text.body;
    assert.match(text, /^✅ Expense submitted successfully/);
    assert.ok(text.includes(`Expense ID: ${expenseRef(e.id)}`));
    assert.ok(text.includes('Amount: ₹840.00'));
    assert.ok(text.includes('Category: Meals & Entertainment'));
    assert.ok(text.includes('Policy check: Passed'));
    assert.ok(text.includes('Status: Pending manager approval'));
    assert.ok(text.includes('passed company policy validation and has been submitted for approval'));
    assert.ok(text.includes('Your expense is available in the Corporate Expense Tracker dashboard.'));
    assert.ok(!text.includes('Open expense:'), 'no link without a usable application address');
    const after_ = await t.prisma.expense.findUnique({ where: { id: e.id } });
    assert.equal(after_.status, 'PENDING_MANAGER_APPROVAL');
    assert.equal(after_.approverId, mgr.memberId, 'routed to the employee\'s manager');
    const trail = (await audits(fin.orgId, 'expense.submitted', e.id)).length + (await audits(fin.orgId, 'expense.confirmed', e.id)).length + (await audits(fin.orgId, 'expense.routed', e.id)).length;
    assert.equal(trail, 3, 'confirmed, submitted and routed are all in the audit history');
    confirmedId = e.id;
  });

  it('a second tap on the same Confirm button changes nothing', async () => {
    const { out } = await incoming(buttonMsg(empNo, `cf:${confirmedId}`, 'Confirm expense'));
    assert.match(out[0].body.text.body, /already submitted and is waiting for approval\. Nothing was changed\./);
    assert.equal((await audits(fin.orgId, 'expense.submitted', confirmedId)).length, 1, 'submitted once');
  });

  it('the same webhook delivery arriving twice (a Meta retry) is processed once', async () => {
    const msg = imageMsg(empNo, addReceipt('image/png', png(receiptJson({ merchant: 'Twice Cafe', amountMinor: 11000 }))));
    await incoming(msg);
    const count = await t.prisma.expense.count({ where: { submitterId: emp.memberId, merchant: 'Twice Cafe' } });
    assert.equal(await post(wrap([msg])), 200);
    assert.equal(await t.prisma.inboundMessage.count({ where: { channel: 'WHATSAPP', providerMessageId: msg.id } }), 1);
    assert.equal(await t.prisma.expense.count({ where: { submitterId: emp.memberId, merchant: 'Twice Cafe' } }), count);
    await t.call('DELETE', `/corp/expenses/${(await lastExpense(emp)).id}`, emp.token);
  });

  // 3 ────────────────────────────────────────────────────────────────────────
  it('Edit details offers the eight details as a list, asks for the value, validates it, and shows the revised card', async () => {
    await sendReceipt(empNo, { merchant: 'Edit Cafe', amountMinor: 84000, invoice: 'INV-7', tax: 4000 });
    const e = await lastExpense(emp);
    const list = (await incoming(buttonMsg(empNo, `ed:${e.id}`, 'Edit details'))).out[0];
    assert.equal(list.body.interactive.type, 'list');
    assert.equal(list.body.interactive.body.text, 'Which expense detail would you like to update?');
    const rows = list.body.interactive.action.sections[0].rows;
    assert.deepEqual(rows.map((r: any) => r.title), ['Merchant name', 'Expense date', 'Amount', 'GST details', 'Category', 'Payment method', 'Business purpose', 'Invoice number']);
    assert.ok(rows.every((r: any) => parseReplyId(r.id)?.expenseId === e.id), 'every row is tied to this draft');

    const ask = (await incoming(listMsg(empNo, `ef:amount:${e.id}`, 'Amount'))).out[0];
    assert.equal(ask.body.text.body, 'Please enter the correct expense amount.');
    const state = await t.prisma.conversationState.findFirst({ where: { memberId: emp.memberId, channel: 'WHATSAPP' } });
    assert.equal(state.expenseId, e.id);
    assert.equal(state.data.editing, 'amount', 'what we are waiting for is kept in the database, so a restart loses nothing');

    // a bad value is refused and we keep waiting
    assert.match((await incoming(textMsg(empNo, 'abc'))).out[0].body.text.body, /could not read that amount/);
    assert.equal((await t.prisma.conversationState.findFirst({ where: { memberId: emp.memberId, channel: 'WHATSAPP' } })).data.editing, 'amount');
    // a good one is applied, and the whole card comes back with the same three buttons
    const card = (await incoming(textMsg(empNo, '850'))).out[0];
    const text: string = card.body.interactive.body.text;
    assert.ok(text.startsWith('The amount has been updated to ₹850.00. Please review the revised expense.'));
    assert.ok(text.includes('Amount: ₹850.00'));
    assert.deepEqual(buttons(card).map((b: any) => b.title), ['Confirm expense', 'Edit details', 'Cancel']);
    const edited = await t.prisma.expense.findUnique({ where: { id: e.id } });
    assert.equal(edited.amountMinor, 85000);
    assert.equal(edited.status, 'NEEDS_CONFIRMATION', 'still not submitted');
    assert.equal((await t.prisma.conversationState.findFirst({ where: { memberId: emp.memberId, channel: 'WHATSAPP' } })).data, null, 'the question is answered');

    // the correction is tracked for the AI accuracy figures once the employee confirms
    await incoming(buttonMsg(empNo, `cf:${e.id}`, 'Confirm expense'));
    const done = await t.prisma.expense.findUnique({ where: { id: e.id } });
    assert.ok(done.aiCorrections.corrected.some((c: any) => c.field === 'amountMinor'));
  });

  it('every detail can be corrected: merchant (even a word like "hello"), GST, category, payment method, purpose, invoice, date', async () => {
    await sendReceipt(empNo, { merchant: 'Fields Cafe', amountMinor: 50000 });
    const e = await lastExpense(emp);
    const change = async (field: string, value: string) => {
      await incoming(listMsg(empNo, `ef:${field}:${e.id}`));
      return (await incoming(textMsg(empNo, value))).out[0].body.interactive.body.text as string;
    };
    assert.match(await change('merchant', 'hello'), /The merchant has been updated to hello\./);
    assert.match(await change('gst', '40'), /The GST amount has been updated to ₹40\.00\./);
    assert.match(await change('category', '6100'), /The category has been updated to Travel\./);
    assert.match(await change('payment', 'cash'), /The payment method has been updated to Cash\./);
    assert.match(await change('purpose', 'Client visit'), /The business purpose has been updated to Client visit\./);
    assert.match(await change('invoice', 'INV-99'), /The invoice number has been updated to INV-99\./);
    assert.match(await change('date', 'yesterday'), /The expense date has been updated to \d{1,2} [A-Z][a-z]+ \d{4}\./);
    const row = await t.prisma.expense.findUnique({ where: { id: e.id } });
    assert.equal(row.merchant, 'hello');
    assert.equal(row.taxTotalMinor, 4000);
    assert.equal(row.glAccountId, travelId);
    assert.equal(row.paymentMethod, 'CASH');
    assert.equal(row.businessPurpose, 'Client visit');
    assert.equal(row.invoiceNumber, 'INV-99');
    assert.equal(row.status, 'NEEDS_CONFIRMATION');
    await t.call('DELETE', `/corp/expenses/${e.id}`, emp.token);
  });

  // 4 ────────────────────────────────────────────────────────────────────────
  it('Cancel asks first; Keep expense keeps it; Yes, cancel discards only that draft', async () => {
    await sendReceipt(empNo, { merchant: 'Cancel Cafe', amountMinor: 20000 });
    const e = await lastExpense(emp);
    const ask = (await incoming(buttonMsg(empNo, `ca:${e.id}`, 'Cancel'))).out[0];
    assert.equal(ask.body.interactive.body.text, 'Are you sure you want to cancel this expense?');
    assert.deepEqual(buttons(ask), [
      { id: `xc:${e.id}`, title: 'Yes, cancel' },
      { id: `kp:${e.id}`, title: 'Keep expense' },
    ]);
    const kept = (await incoming(buttonMsg(empNo, `kp:${e.id}`, 'Keep expense'))).out;
    assert.match(kept[0].body.text.body, /kept your expense draft/);
    assert.equal(kept[1].body.type, 'interactive', 'the card is shown again');
    assert.equal((await t.prisma.expense.findUnique({ where: { id: e.id } })).status, 'NEEDS_CONFIRMATION');

    const gone = (await incoming(buttonMsg(empNo, `xc:${e.id}`, 'Yes, cancel'))).out[0];
    assert.equal(gone.body.text.body, 'Your expense draft has been cancelled. You can send another receipt whenever you are ready.');
    assert.equal(await t.prisma.expense.findUnique({ where: { id: e.id } }), null, 'the draft is gone');
    assert.equal((await t.prisma.expense.findUnique({ where: { id: confirmedId } })).status, 'PENDING_MANAGER_APPROVAL', 'a submitted expense is never touched');
    // an old button on the cancelled draft finds nothing
    assert.match((await incoming(buttonMsg(empNo, `cf:${e.id}`))).out[0].body.text.body, /could not find that expense/);
  });

  // 5 ────────────────────────────────────────────────────────────────────────
  it('two pending drafts: each button acts on its own draft, and the other is left alone', async () => {
    await sendReceipt(empNo, { merchant: 'Alpha Cafe', amountMinor: 11100 });
    const a = await lastExpense(emp);
    const second = await sendReceipt(empNo, { merchant: 'Beta Cabs', amountMinor: 22200, code: '6100' });
    const b = await lastExpense(emp);
    assert.notEqual(a.id, b.id);
    assert.ok(second.out.some((m) => m.body.type === 'text' && /earlier expense/i.test(m.body.text?.body ?? '')), 'the employee is told about the earlier draft');
    assert.deepEqual(buttons(second.out.find((m) => m.body.type === 'interactive')!).map((x: any) => x.id), [`cf:${b.id}`, `ed:${b.id}`, `ca:${b.id}`]);

    // the OLD draft's button confirms the old draft, not the newest
    const { out } = await incoming(buttonMsg(empNo, `cf:${a.id}`));
    assert.ok(out[0].body.text.body.includes(`Expense ID: ${expenseRef(a.id)}`));
    assert.equal((await t.prisma.expense.findUnique({ where: { id: a.id } })).status, 'PENDING_MANAGER_APPROVAL');
    assert.equal((await t.prisma.expense.findUnique({ where: { id: b.id } })).status, 'NEEDS_CONFIRMATION', 'the other draft is untouched');
    // a typed YES goes to the one the chat is currently following
    assert.ok((await incoming(textMsg(empNo, 'YES'))).out[0].body.text.body.includes(`Expense ID: ${expenseRef(b.id)}`));
  });

  // 6 ────────────────────────────────────────────────────────────────────────
  it('policy: needing review is said plainly with the real limit; a blocking rule stops the submission and offers a way out', async () => {
    await clearRules();
    await t.call('POST', '/corp/policies', fin.token, { name: 'Limit 400', type: 'PER_EXPENSE_LIMIT', params: { maxAmountMinor: 40000 }, severity: 'REQUIRE_REVIEW' });
    await sendReceipt(empNo, { merchant: 'Gamma Taxi', amountMinor: 45000, code: '6100' });
    const g = await lastExpense(emp);
    const review: string = (await incoming(buttonMsg(empNo, `cf:${g.id}`))).out[0].body.text.body;
    assert.ok(review.includes('Policy check: Needs review'));
    assert.ok(review.includes('exceeds the configured spending limit and has been submitted for additional review'));
    assert.ok(review.includes('Limit: ₹400.00. This expense: ₹450.00.'), 'the limit comes from the rule, not from us');
    assert.match(review, /Reason: .*₹400/);
    assert.equal((await t.prisma.expense.findUnique({ where: { id: g.id } })).status, 'PENDING_MANAGER_APPROVAL');

    await clearRules();
    await t.call('POST', '/corp/policies', fin.token, { name: 'Cap 300', type: 'PER_EXPENSE_LIMIT', params: { maxAmountMinor: 30000 }, severity: 'BLOCK' });
    await sendReceipt(empNo, { merchant: 'Delta Taxi', amountMinor: 45000, code: '6100' });
    const d = await lastExpense(emp);
    const blocked = (await incoming(buttonMsg(empNo, `cf:${d.id}`))).out;
    assert.equal(blocked.length, 1);
    const bt: string = blocked[0].body.interactive.body.text;
    assert.ok(bt.startsWith('Your expense cannot be submitted because it does not meet the company expense policy.'));
    assert.match(bt, /Reason: .*₹300/);
    assert.ok(!bt.includes('✅'), 'no success message when the submission failed');
    assert.deepEqual(buttons(blocked[0]).map((x: any) => x.title), ['Edit details', 'Cancel']);
    assert.equal((await t.prisma.expense.findUnique({ where: { id: d.id } })).status, 'NEEDS_CONFIRMATION');
    // fix it and try again
    await incoming(buttonMsg(empNo, `ed:${d.id}`));
    await incoming(listMsg(empNo, `ef:amount:${d.id}`));
    await incoming(textMsg(empNo, '250'));
    assert.match((await incoming(buttonMsg(empNo, `cf:${d.id}`))).out[0].body.text.body, /^✅ Expense submitted successfully/);
    await clearRules();
  });

  it('a manager\'s own receipt is automatically approved', async () => {
    const { out } = await sendReceipt(mgrNo, { merchant: 'Manager Lunch', amountMinor: 33300 });
    const e = await lastExpense(mgr);
    assert.equal(e.status, 'APPROVED');
    assert.ok(out.some((m) => m.body.text?.body.includes('Status: Approved automatically')));
    assert.ok(out.every((m) => !m.body.interactive));
    const row = await t.prisma.expense.findUnique({ where: { id: e.id } });
    assert.notEqual(row.approverId, mgr.memberId);
  });

  it('with an application address configured, the message carries an Open expense link to the right expense', async () => {
    process.env.WEB_URL = 'https://expenses.example.com';
    try {
      await sendReceipt(empNo, { merchant: 'Link Cafe', amountMinor: 12300 });
      const e = await lastExpense(emp);
      const text: string = (await incoming(buttonMsg(empNo, `cf:${e.id}`))).out[0].body.text.body;
      assert.ok(text.includes(`Open expense: https://expenses.example.com/expenses/${e.id}`));
    } finally {
      delete process.env.WEB_URL;
    }
  });

  // 7 ────────────────────────────────────────────────────────────────────────
  it('buttons cannot be used by someone else: another employee, another organisation, a stranger, or a made-up id', async () => {
    await sendReceipt(empNo, { merchant: 'Private Cafe', amountMinor: 14400 });
    const e = await lastExpense(emp);
    // a colleague in the same organisation
    assert.match((await incoming(buttonMsg(emp2No, `cf:${e.id}`))).out[0].body.text.body, /could not find that expense/);
    // an employee of a different organisation
    assert.match((await incoming(buttonMsg(otherNo, `cf:${e.id}`))).out[0].body.text.body, /could not find that expense/);
    // a number that is not linked to anyone
    const stranger = phone();
    const strangerMsg = buttonMsg(stranger, `cf:${e.id}`);
    assert.equal(await post(wrap([strangerMsg])), 200);
    const row = await t.prisma.inboundMessage.findFirst({ where: { providerMessageId: strangerMsg.id } });
    assert.equal(row.memberId, null);
    assert.equal(row.attachmentRef, null, 'nothing from a stranger is kept');
    // a malformed id
    const bad = (await incoming(buttonMsg(empNo, 'cf:not-a-real-id'))).out[0].body.text.body;
    assert.match(bad, /could not use that message|could not find that expense/);
    assert.equal((await t.prisma.expense.findUnique({ where: { id: e.id } })).status, 'NEEDS_CONFIRMATION', 'nobody changed it');
    await t.call('DELETE', `/corp/expenses/${e.id}`, emp.token);
  });

  // 8 ────────────────────────────────────────────────────────────────────────
  it('duplicates and other receipt problems are handled kindly and never lose the receipt', async () => {
    // the same file twice: the second card warns
    const bytes = png(receiptJson({ merchant: 'Dup Cafe', amountMinor: 77700, invoice: 'D-1' }));
    await incoming(imageMsg(empNo, addReceipt('image/png', bytes)));
    const dup = (await incoming(imageMsg(empNo, addReceipt('image/png', bytes)))).out.find((m) => m.body.type === 'interactive')!;
    assert.match(dup.body.interactive.body.text, /looks like an expense you already have/);
    for (const x of await t.prisma.expense.findMany({ where: { submitterId: emp.memberId, merchant: 'Dup Cafe' } })) await t.call('DELETE', `/corp/expenses/${x.id}`, emp.token);

    // blurry: a helpful message, the file is kept, no expense
    const expensesBefore = await t.prisma.expense.count({ where: { submitterId: emp.memberId } });
    const receiptsBefore = await t.prisma.receipt.count({ where: { uploaderId: emp.memberId } });
    const blurry = await incoming(imageMsg(empNo, addReceipt('image/png', png('BLURRY'))));
    assert.match(blurry.out.at(-1)!.body.text.body, /clearer photo/);
    assert.equal(await t.prisma.expense.count({ where: { submitterId: emp.memberId } }), expensesBefore);
    assert.equal(await t.prisma.receipt.count({ where: { uploaderId: emp.memberId } }), receiptsBefore + 1, 'the receipt is saved');

    // AI failure: the same helpful message
    const failed = await incoming(imageMsg(empNo, addReceipt('image/png', png('FAIL_EXTRACTION'))));
    assert.match(failed.out.at(-1)!.body.text.body, /clearer photo/);

    // password-protected PDF
    const locked = await incoming(docMsg(empNo, addReceipt('application/pdf', pdf('PASSWORD_PROTECTED_PDF'))));
    assert.match(locked.out.at(-1)!.body.text.body, /password protected/);

    // a type we cannot use, and bytes that are not really an image
    const zip = await incoming({ id: mid(), from: empNo, type: 'document', document: { id: '12345678', mime_type: 'application/zip', filename: 'x.zip' } });
    assert.match(zip.out.at(-1)!.body.text.body, /could not use that message/);
    const fake = await incoming(imageMsg(empNo, addReceipt('image/png', Buffer.from('this is not an image at all'))));
    assert.match(fake.out.at(-1)!.body.text.body, /could not use that file/);
    await t.prisma.conversationState.deleteMany({ where: { memberId: emp.memberId } });
  });

  it('a PDF invoice and a text description each become a draft with the same buttons', async () => {
    const doc = await incoming(docMsg(empNo, addReceipt('application/pdf', await imagePdf(receiptJson({ merchant: 'Pdf Traders', amountMinor: 56000, invoice: 'P-9', tax: 6000 })))));
    const card = doc.out.find((m) => m.body.type === 'interactive')!;
    assert.match(card.body.interactive.body.text, /Merchant: Pdf Traders/);
    assert.ok(doc.out[0].body.text.body.startsWith('Receipt received.'), 'a PDF is acknowledged too');
    const pe = await lastExpense(emp);
    assert.equal((await t.prisma.receipt.findFirst({ where: { expenseId: pe.id } })).mimeType, 'application/pdf');
    await t.call('DELETE', `/corp/expenses/${pe.id}`, emp.token);

    const text = await incoming(textMsg(empNo, 'Spent Rs 450 on a taxi for a client meeting'));
    const tc = text.out.find((m) => m.body.type === 'interactive')!;
    assert.match(tc.body.interactive.body.text, /I have understood the following expense:/);
    assert.deepEqual(buttons(tc).map((b: any) => b.title), ['Confirm expense', 'Edit details', 'Cancel']);
    assert.ok(!text.out.some((m) => /Receipt received/.test(m.body.text?.body ?? '')), 'no receipt acknowledgement for a text expense');
  });

  it('the typed commands still work as a fallback: DETAILS, EDIT, YES and CANCEL', async () => {
    const e = await lastExpense(emp); // the text expense from the test above is waiting
    assert.equal(e.status, 'NEEDS_CONFIRMATION');
    assert.equal((await incoming(textMsg(empNo, 'details'))).out[0].body.type, 'interactive');
    assert.equal((await incoming(textMsg(empNo, 'edit'))).out[0].body.interactive.type, 'list');
    assert.match((await incoming(textMsg(empNo, 'cancel'))).out[0].body.text.body, /Cancelled/);
    assert.equal(await t.prisma.expense.findUnique({ where: { id: e.id } }), null);
  });

  // 9 ────────────────────────────────────────────────────────────────────────
  it('approval notices use the agreed wording and are recorded as "accepted", never as "delivered"', async () => {
    // an expense from emp2, waiting for the manager
    await sendReceipt(emp2No, { merchant: 'Notice Cafe', amountMinor: 64000, invoice: 'N-1' });
    const e = await lastExpense(emp2);
    await incoming(buttonMsg(emp2No, `cf:${e.id}`));

    const from = sent.length;
    const approved = await t.call('POST', `/corp/approvals/${e.id}/decision`, mgr.token, { decision: 'APPROVED' });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    await new Promise((r) => setTimeout(r, 2500)); // the notice is sent just after the answer
    const notice = sent.slice(from).find((m) => m.to === emp2No)!;
    assert.equal(notice.body.text.body, `✅ Expense approved\nExpense ID: ${expenseRef(e.id)}\nAmount: ₹640.00\nStatus: Approved`);
    const rows = await audits(fin.orgId, 'expense.notified', e.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].after.providerMessageId, notice.id);
    assert.equal(rows[0].after.outcome, 'accepted_by_provider');

    // the employee's own detail view shows it, honestly
    const d = await detail(emp2, e.id);
    assert.equal(d.reference, expenseRef(e.id));
    assert.ok(d.timeline.some((x: any) => x.action === 'expense.notified'));
  });

  it('rejection shows the reason; a clarification offers an Update details button that sends the answer back to the approver', async () => {
    await sendReceipt(empNo, { merchant: 'Reject Cafe', amountMinor: 18000 });
    const r = await lastExpense(emp);
    await incoming(buttonMsg(empNo, `cf:${r.id}`));
    let from = sent.length;
    const rej = await t.call('POST', `/corp/approvals/${r.id}/decision`, mgr.token, { decision: 'REJECTED', comment: 'Not a business expense' });
    assert.equal(rej.status, 200);
    await new Promise((x) => setTimeout(x, 2500));
    assert.equal(sent.slice(from).find((m) => m.to === empNo)!.body.text.body, `❌ Expense rejected\nExpense ID: ${expenseRef(r.id)}\nReason: Not a business expense`);

    await sendReceipt(empNo, { merchant: 'Clarify Cafe', amountMinor: 19000 });
    const c = await lastExpense(emp);
    await incoming(buttonMsg(empNo, `cf:${c.id}`));
    from = sent.length;
    await t.call('POST', `/corp/approvals/${c.id}/decision`, mgr.token, { decision: 'NEEDS_CLARIFICATION', comment: 'What was the purpose?' });
    await new Promise((x) => setTimeout(x, 2500));
    const q = sent.slice(from).find((m) => m.to === empNo)!;
    assert.match(q.body.interactive.body.text, /Additional information is required for your expense\./);
    assert.match(q.body.interactive.body.text, /Question: What was the purpose\?/);
    assert.deepEqual(buttons(q), [{ id: `ed:${c.id}`, title: 'Update details' }]);

    // the employee answers from the button
    await incoming(buttonMsg(empNo, `ed:${c.id}`));
    await incoming(listMsg(empNo, `ef:purpose:${c.id}`));
    const answered = (await incoming(textMsg(empNo, 'Client visit in Chennai'))).out[0].body.text.body;
    assert.match(answered, /sent back to the approver/);
    assert.equal((await t.prisma.expense.findUnique({ where: { id: c.id } })).status, 'PENDING_MANAGER_APPROVAL');
  });

  it('nobody approves their own expense, and an employee cannot decide at all', async () => {
    await sendReceipt(empNo, { merchant: 'Self Cafe', amountMinor: 21000 });
    const e = await lastExpense(emp);
    await incoming(buttonMsg(empNo, `cf:${e.id}`));
    assert.equal((await t.call('POST', `/corp/approvals/${e.id}/decision`, emp.token, { decision: 'APPROVED' })).status, 403);
    assert.equal((await t.prisma.expense.findUnique({ where: { id: e.id } })).status, 'PENDING_MANAGER_APPROVAL');
  });

  it('outside the 24-hour window no free-form message is attempted, and the notice is recorded as unavailable', async () => {
    await sendReceipt(emp2No, { merchant: 'Window Cafe', amountMinor: 17000 });
    const e = await lastExpense(emp2);
    await incoming(buttonMsg(emp2No, `cf:${e.id}`));
    // 49 hours since this employee last wrote: their messages AND the moment they linked (that was a message from them too)
    await t.prisma.inboundMessage.updateMany({ where: { memberId: emp2.memberId, channel: 'WHATSAPP' }, data: { createdAt: new Date(Date.now() - 49 * 3_600_000) } });
    await t.prisma.channelIdentity.updateMany({ where: { memberId: emp2.memberId, channel: 'WHATSAPP' }, data: { createdAt: new Date(Date.now() - 49 * 3_600_000) } });
    const from = sent.length;
    await t.call('POST', `/corp/approvals/${e.id}/decision`, mgr.token, { decision: 'APPROVED' });
    await new Promise((x) => setTimeout(x, 2500));
    assert.equal(sent.slice(from).filter((m) => m.to === emp2No).length, 0, 'nothing was sent');
    const rows = await audits(fin.orgId, 'expense.notification_unavailable', e.id);
    assert.equal(rows.length, 1);
    assert.match(rows[0].after.reason, /24 hours.*no approved message template/);
    assert.equal((await t.prisma.expense.findUnique({ where: { id: e.id } })).status, 'APPROVED', 'the approval itself is unaffected');
  });

  it('when Meta refuses the message, the approval still stands and the audit log says it was not sent', async () => {
    await sendReceipt(empNo, { merchant: 'Refused Cafe', amountMinor: 23000 });
    const e = await lastExpense(emp);
    await incoming(buttonMsg(empNo, `cf:${e.id}`));
    failSends = true;
    try {
      await t.call('POST', `/corp/approvals/${e.id}/decision`, mgr.token, { decision: 'APPROVED' });
      await new Promise((x) => setTimeout(x, 2500));
    } finally {
      failSends = false;
    }
    assert.equal((await t.prisma.expense.findUnique({ where: { id: e.id } })).status, 'APPROVED');
    const rows = await audits(fin.orgId, 'expense.notification_not_sent', e.id);
    assert.equal(rows.length, 1);
    assert.match(rows[0].after.reason, /131031/);
  });

  it('when Meta later reports a message failed (131031) it is recorded on the expense, and further sends pause instead of piling up', async () => {
    resetSendBreaker();
    await sendReceipt(empNo, { merchant: 'Locked Cafe', amountMinor: 24000 });
    const e = await lastExpense(emp);
    await incoming(buttonMsg(empNo, `cf:${e.id}`));
    await t.call('POST', `/corp/approvals/${e.id}/decision`, mgr.token, { decision: 'APPROVED' });
    await new Promise((x) => setTimeout(x, 2500));
    const notified = (await audits(fin.orgId, 'expense.notified', e.id))[0];
    assert.ok(notified, 'the request was accepted');
    // the delivery report arrives: failed, 131031
    assert.equal(await post(wrapStatuses([{ id: notified.after.providerMessageId, status: 'failed', recipient_id: empNo, timestamp: '1', errors: [{ code: 131031, title: 'Business Account locked' }] }])), 200);
    const failedRows = await audits(fin.orgId, 'expense.notification_failed', e.id);
    assert.equal(failedRows.length, 1);
    assert.equal(failedRows[0].after.code, 131031);
    const d = await detail(emp, e.id);
    assert.ok(d.timeline.some((x: any) => x.action === 'expense.notification_failed'), 'the app can show "not delivered"');
    // sending is now paused: the real adapter refuses before it would call Meta
    assert.ok(sendPauseRemaining() > 0);
    let called = false;
    const guarded = createWhatsAppAdapter(() => ({ accessToken: 'x', phoneNumberId: '123456789012345' }), async () => ((called = true), Response.json({})));
    await assert.rejects(guarded.send('+919000000000', 'hi'), /paused.*131031.*Not attempted/);
    assert.equal(called, false, 'Meta was not called');
    // and a notice during the pause is recorded, not attempted
    const before = sent.length;
    await notifyExpense(fin.orgId!, emp.memberId!, e.id, { kind: 'text', text: 'x' }, [{ channel: 'WHATSAPP', adapter: guarded, ready: () => true }]);
    assert.equal(sent.length, before);
    assert.ok((await audits(fin.orgId, 'expense.notification_not_sent', e.id)).some((r: any) => /paused/.test(r.after.reason)));
    resetSendBreaker();
  });

  it('a disconnected account can no longer use its old buttons', async () => {
    await sendReceipt(emp2No, { merchant: 'Gone Cafe', amountMinor: 15000 });
    const e = await lastExpense(emp2);
    const link = (await t.call('GET', '/corp/channels', emp2.token)).body.find((c: any) => c.channel === 'WHATSAPP');
    assert.equal((await t.call('DELETE', `/corp/channels/${link.id}`, emp2.token)).status, 204);
    const msg = buttonMsg(emp2No, `cf:${e.id}`);
    assert.equal(await post(wrap([msg])), 200);
    const row = await t.prisma.inboundMessage.findFirst({ where: { providerMessageId: msg.id } });
    assert.equal(row.memberId, null, 'treated as an unknown number again');
    assert.equal((await t.prisma.expense.findUnique({ where: { id: e.id } })).status, 'NEEDS_CONFIRMATION');
  });

  // ── The 24-hour window, on a controlled clock (nothing here waits for real time to pass) ──

  /** Puts the employee's last message at `at`, and the moment they linked well before it, so only the message decides. */
  const setLastMessage = async (u: TestUser, at: number) => {
    await t.prisma.inboundMessage.updateMany({ where: { memberId: u.memberId, channel: 'WHATSAPP' }, data: { createdAt: new Date(at - 60_000) } });
    const newest = await t.prisma.inboundMessage.findFirst({ where: { memberId: u.memberId, channel: 'WHATSAPP' }, orderBy: { createdAt: 'desc' } });
    if (newest) await t.prisma.inboundMessage.update({ where: { id: newest.id }, data: { createdAt: new Date(at) } });
    else {
      // an earlier test removed every message from this employee: put one back, as a real earlier message
      const id = (await t.prisma.orgMember.findUnique({ where: { id: u.memberId! } }))!.organizationId;
      await t.prisma.inboundMessage.create({
        data: { channel: 'WHATSAPP', providerMessageId: `seed-${Date.now()}-${Math.random()}`, externalId: empNo, externalIdHash: 'seed', externalIdMasked: '••••0000', organizationId: id, memberId: u.memberId!, status: 'DONE', createdAt: new Date(at) },
      });
    }
    await t.prisma.channelIdentity.updateMany({ where: { memberId: u.memberId, channel: 'WHATSAPP' }, data: { createdAt: new Date(at - 200 * 3_600_000) } });
  };
  const H = 3_600_000;
  const outsideNotices = (expenseId: string) => audits(fin.orgId, 'expense.notification_unavailable', expenseId);

  it('the window follows the employee\'s own messages: open until 24 hours after the last one, reopened by the next', async () => {
    const e = await lastExpense(emp);
    const T0 = Date.now();
    await setLastMessage(emp, T0);
    const text = (s: string) => ({ kind: 'text' as const, text: s });
    const sendAt = async (now: number) => {
      const from = sent.length;
      await notifyExpense(fin.orgId!, emp.memberId!, e.id, text(`at ${now}`), undefined, now);
      return sent.slice(from).filter((m) => m.to === empNo);
    };
    assert.equal((await sendAt(T0 + 1 * H)).length, 1, '1 hour after: open');
    assert.equal((await sendAt(T0 + 23 * H + 59 * 60_000)).length, 1, '23 h 59 min after: still open');
    const unavailableBefore = (await outsideNotices(e.id)).length;
    assert.equal((await sendAt(T0 + 24 * H + 60_000)).length, 0, '24 h 1 min after: closed, nothing sent');
    assert.equal((await outsideNotices(e.id)).length, unavailableBefore + 1, 'and the audit log says why');
    // the employee writes again 30 hours in: the window is open again from then
    await setLastMessage(emp, T0 + 30 * H);
    assert.equal((await sendAt(T0 + 30 * H + 5 * 60_000)).length, 1, 'a new message from the employee reopens it');
    assert.equal((await sendAt(T0 + 54 * H + 60_000)).length, 0, 'and it closes 24 hours after that one');
  });

  it('inside the window an interactive message is sent as buttons; outside it nothing is sent, and no template is ever used', async () => {
    const e = await lastExpense(emp);
    const T0 = Date.now();
    await setLastMessage(emp, T0);
    const msg = clarificationMessage(e.id, expenseRef(e.id), 'What was the purpose?');
    const from = sent.length;
    await notifyExpense(fin.orgId!, emp.memberId!, e.id, msg, undefined, T0 + 2 * H);
    const inside = sent.slice(from).filter((m) => m.to === empNo);
    assert.equal(inside.length, 1);
    assert.equal(inside[0].body.type, 'interactive');
    assert.deepEqual(buttons(inside[0]), [{ id: `ed:${e.id}`, title: 'Update details' }]);
    const mark = sent.length;
    await notifyExpense(fin.orgId!, emp.memberId!, e.id, msg, undefined, T0 + 25 * H);
    assert.equal(sent.slice(mark).length, 0, 'no free-form or interactive message outside the window');
    // Message templates are not configured in this system, so none may ever be sent, inside the window or outside it.
    assert.equal(sent.filter((m) => m.body.type === 'template').length, 0);
  });

  it('the employee and the manager have separate windows: one being closed never blocks or opens the other', async () => {
    const e = await lastExpense(emp);
    const T0 = Date.now();
    await setLastMessage(emp, T0 - 30 * H); // the employee last wrote 30 hours ago: closed
    await setLastMessage(mgr, T0 - 1 * H); // the manager wrote an hour ago: open
    const from = sent.length;
    await notifyChat(fin.orgId!, emp.memberId!, 'notice for the employee', undefined, T0);
    await notifyChat(fin.orgId!, mgr.memberId!, 'notice for the manager', undefined, T0);
    await notifyExpense(fin.orgId!, emp.memberId!, e.id, { kind: 'text', text: 'about the expense' }, undefined, T0);
    const out = sent.slice(from);
    assert.deepEqual(out.map((m) => [m.to, m.body.text.body]), [[mgrNo, 'notice for the manager']], 'only the manager, whose window is open');
    // swap them
    await setLastMessage(emp, T0 - 1 * H);
    await setLastMessage(mgr, T0 - 30 * H);
    const mark = sent.length;
    await notifyChat(fin.orgId!, emp.memberId!, 'notice for the employee', undefined, T0);
    await notifyChat(fin.orgId!, mgr.memberId!, 'notice for the manager', undefined, T0);
    assert.deepEqual(sent.slice(mark).map((m) => [m.to, m.body.text.body]), [[empNo, 'notice for the employee']]);
  });

  it('a newly linked employee is inside the window (linking was a message from them), and a link made long ago is not', async () => {
    const T0 = Date.now();
    const e = await lastExpense(emp);
    await t.prisma.inboundMessage.deleteMany({ where: { memberId: emp.memberId, channel: 'WHATSAPP' } });
    await t.prisma.channelIdentity.updateMany({ where: { memberId: emp.memberId, channel: 'WHATSAPP' }, data: { createdAt: new Date(T0 - 2 * H) } });
    let from = sent.length;
    await notifyExpense(fin.orgId!, emp.memberId!, e.id, { kind: 'text', text: 'hello' }, undefined, T0);
    assert.equal(sent.slice(from).filter((m) => m.to === empNo).length, 1, 'linked 2 hours ago, nothing since: open');
    await t.prisma.channelIdentity.updateMany({ where: { memberId: emp.memberId, channel: 'WHATSAPP' }, data: { createdAt: new Date(T0 - 40 * H) } });
    from = sent.length;
    await notifyExpense(fin.orgId!, emp.memberId!, e.id, { kind: 'text', text: 'hello' }, undefined, T0);
    assert.equal(sent.slice(from).filter((m) => m.to === empNo).length, 0, 'linked 40 hours ago, nothing since: closed');
  });

  // ── The window uses the time the employee ACTUALLY sent each message (Meta's timestamp), not when we processed it ──

  const unix = (ms: number) => String(Math.floor(ms / 1000));
  const stamped = <T extends object>(m: T, ms: number) => ({ ...m, timestamp: unix(ms) });
  const ageOf = async (providerMessageId: string) => {
    const row = await t.prisma.inboundMessage.findFirst({ where: { channel: 'WHATSAPP', providerMessageId } });
    return row ? row.createdAt.getTime() : null;
  };

  it('a late webhook is dated from when the employee sent it, so it cannot stretch the window', async () => {
    const e = await lastExpense(emp);
    const T0 = Date.now();
    await setLastMessage(emp, T0 - 60 * H);
    // sent 26 hours ago, but Meta only delivered it now
    const late = stamped(textMsg(empNo, 'sent a day ago'), T0 - 26 * H);
    assert.equal(await post(wrap([late])), 200);
    const at = (await ageOf(late.id))!;
    assert.ok(Math.abs(at - (T0 - 26 * H)) < 2_000, 'the stored time is when it was sent');
    const from = sent.length;
    await notifyExpense(fin.orgId!, emp.memberId!, e.id, { kind: 'text', text: 'x' }, undefined, T0);
    assert.equal(sent.slice(from).filter((m) => m.to === empNo).length, 0, 'the window is closed, whatever the delivery time');
    // sent 2 hours ago and delivered late: the window is open, and closes 22 hours from now, not 24
    const recent = stamped(textMsg(empNo, 'sent two hours ago'), T0 - 2 * H);
    assert.equal(await post(wrap([recent])), 200);
    const mark = sent.length;
    await notifyExpense(fin.orgId!, emp.memberId!, e.id, { kind: 'text', text: 'y' }, undefined, T0);
    assert.equal(sent.slice(mark).filter((m) => m.to === empNo).length, 1);
    const mark2 = sent.length;
    await notifyExpense(fin.orgId!, emp.memberId!, e.id, { kind: 'text', text: 'z' }, undefined, T0 + 22 * H + 60_000);
    assert.equal(sent.slice(mark2).filter((m) => m.to === empNo).length, 0, '24 hours after the real send time it is closed');
  });

  it('a duplicate delivery of the same message cannot move the window, whatever timestamp it carries', async () => {
    const T0 = Date.now();
    await setLastMessage(emp, T0 - 60 * H);
    const first = stamped(textMsg(empNo, 'once'), T0 - 30 * H);
    assert.equal(await post(wrap([first])), 200);
    const at = await ageOf(first.id);
    // Meta retries it now, with a much newer timestamp
    assert.equal(await post(wrap([stamped(first, T0)])), 200);
    assert.equal(await post(wrap([first])), 200);
    assert.equal(await t.prisma.inboundMessage.count({ where: { channel: 'WHATSAPP', providerMessageId: first.id } }), 1, 'stored once');
    assert.equal(await ageOf(first.id), at, 'and its time did not change');
  });

  it('a missing, malformed or future timestamp is not trusted: the time we received it is used', async () => {
    const T0 = Date.now();
    for (const ts of [undefined, 'soon', '12', unix(T0 + 3 * 24 * H), unix(T0 - 30 * 24 * H)]) {
      const m: any = textMsg(empNo, 'odd timestamp');
      if (ts !== undefined) m.timestamp = ts;
      assert.equal(await post(wrap([m])), 200);
      const at = (await ageOf(m.id))!;
      assert.ok(Math.abs(at - Date.now()) < 5_000, `"${ts}" falls back to the time received`);
    }
  });

  it('the verified linking message is dated from its own timestamp: a new employee gets interactive replies, a late-delivered link does not', async () => {
    const e = await lastExpense(emp);
    const linkWith = async (name: string, phoneNo: string, ageMs: number) => {
      const u = await t.register(name);
      await t.addMember(fin, u, 'EMPLOYEE', mgr.memberId);
      const c = await t.call('POST', '/corp/channels/link-code', u.token, { channel: 'WHATSAPP' });
      const msg = stamped(textMsg(phoneNo, c.body.whatsapp.message), Date.now() - ageMs);
      assert.equal(await post(wrap([msg])), 200);
      return u;
    };
    const freshNo = phone();
    const fresh = await linkWith('IFresh', freshNo, 2 * 60_000); // sent 2 minutes ago
    const identity = await t.prisma.channelIdentity.findFirst({ where: { memberId: fresh.memberId, channel: 'WHATSAPP' } });
    assert.ok(Math.abs(identity.createdAt.getTime() - (Date.now() - 2 * 60_000)) < 5_000, 'the link time is the message time');
    const mark = sent.length;
    await notifyExpense(fin.orgId!, fresh.memberId!, e.id, clarificationMessage(e.id, expenseRef(e.id), 'Why?'), undefined, Date.now());
    const got = sent.slice(mark).filter((m) => m.to === freshNo);
    assert.equal(got.length, 1, 'a newly linked employee is inside the window');
    assert.equal(got[0].body.type, 'interactive', 'and receives real interactive buttons');

    const lateNo = phone();
    const late = await linkWith('ILate', lateNo, 30 * H); // the link message was sent 30 hours ago and only now delivered
    const lateIdentity = await t.prisma.channelIdentity.findFirst({ where: { memberId: late.memberId, channel: 'WHATSAPP' } });
    assert.ok(Math.abs(lateIdentity.createdAt.getTime() - (Date.now() - 30 * H)) < 5_000);
    const mark2 = sent.length;
    await notifyExpense(fin.orgId!, late.memberId!, e.id, { kind: 'text', text: 'x' }, undefined, Date.now());
    assert.equal(sent.slice(mark2).filter((m) => m.to === lateNo).length, 0, 'the window opened 30 hours ago, so it is closed');
  });

  it('conversation state survives a restart: a half-finished edit continues with a fresh adapter and no memory of the past', async () => {
    const T0 = Date.now();
    await setLastMessage(emp, T0);
    await sendReceipt(empNo, { merchant: 'Restart Cafe', amountMinor: 40000 });
    const e = await lastExpense(emp);
    await incoming(buttonMsg(empNo, `ed:${e.id}`));
    await incoming(listMsg(empNo, `ef:merchant:${e.id}`));
    // "restart": everything held in memory is dropped and the adapter is built again; only the database remains
    resetSendBreaker();
    registerAdapter(createWhatsAppAdapter(() => ({ accessToken: 'test-token', phoneNumberId: '123456789012345', graphVersion: 'v25.0' }), fakeFetch, open));
    const state = await t.prisma.conversationState.findFirst({ where: { memberId: emp.memberId, channel: 'WHATSAPP' } });
    assert.equal(state.expenseId, e.id);
    assert.equal(state.data.editing, 'merchant');
    const card = (await incoming(textMsg(empNo, 'Renamed Cafe'))).out[0];
    assert.match(card.body.interactive.body.text, /The merchant has been updated to Renamed Cafe\./);
    assert.equal((await t.prisma.expense.findUnique({ where: { id: e.id } })).merchant, 'Renamed Cafe');
    // and the buttons on the card still point at the right draft
    assert.ok(buttons(card).every((b: any) => b.id.endsWith(e.id)));
  });

  it('nothing is hidden or duplicated: confirming sends exactly one reply to the employee and one notice to the approver, a decision exactly one notice', async () => {
    const T0 = Date.now();
    await setLastMessage(emp, T0);
    await setLastMessage(mgr, T0);
    await t.prisma.inboundMessage.deleteMany({ where: { memberId: emp.memberId, channel: 'WHATSAPP', createdAt: { lt: new Date(T0 - 5 * H) } } });
    // the receipt itself is a new message from the employee; count EVERYTHING sent to anyone from here on
    const start = sent.length;
    await sendReceipt(empNo, { merchant: 'Count Cafe', amountMinor: 26000 });
    const e = await lastExpense(emp);
    await incoming(buttonMsg(empNo, `cf:${e.id}`));
    await new Promise((x) => setTimeout(x, 800)); // the approver's notice is sent just after the reply
    const all = sent.slice(start);
    const byRecipient = (to: string) => all.filter((m) => m.to === to);
    assert.equal(byRecipient(empNo).filter((m) => m.body.type === 'text' && /Receipt received/.test(m.body.text.body)).length, 1, 'one acknowledgement');
    assert.equal(byRecipient(empNo).filter((m) => m.body.type === 'interactive').length, 1, 'one card');
    assert.equal(byRecipient(empNo).filter((m) => m.body.type === 'text' && /Expense submitted successfully/.test(m.body.text.body)).length, 1, 'one submission reply');
    assert.equal(byRecipient(mgrNo).length, 1, 'exactly one notice to the approver');
    assert.match(byRecipient(mgrNo)[0].body.text.body, /Count Cafe/);
    assert.deepEqual([...new Set(all.map((m) => m.to))].sort(), [empNo, mgrNo].sort(), 'and nobody else was messaged');
    assert.equal(all.length, byRecipient(empNo).length + 1, 'no stray message to anyone');

    const mark = sent.length;
    await t.call('POST', `/corp/approvals/${e.id}/decision`, mgr.token, { decision: 'APPROVED' });
    await new Promise((x) => setTimeout(x, 800));
    const after = sent.slice(mark);
    assert.equal(after.length, 1, 'a decision sends one notice');
    assert.equal(after[0].to, empNo);
    assert.equal((await audits(fin.orgId, 'expense.notified', e.id)).length, 1, 'and records it once');
  });
});
