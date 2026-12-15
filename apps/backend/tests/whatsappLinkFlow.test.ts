// The "Connect WhatsApp" flow: the company number and the prefilled message, linking from that message, and the
// chat commands added with it. Signed-webhook tests here are SIMULATED Meta deliveries, not real WhatsApp messages.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'crypto';
import { startApp, type Ctx, type TestUser } from './helpers';
import { codeCandidates } from '../src/channels/linking';
import { normalizeWhatsAppStatuses } from '../src/channels/whatsapp';
import { processMessage } from '../src/pipeline/process';
import { digitsOf, linkMessage, resetWhatsappNumberCache, whatsappBusinessNumber, whatsappLinkUrl } from '../src/channels/whatsappNumber';

const SECRET = 'test-app-secret';
const sign = (body: string) => `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
const phone = () => `91${Math.floor(7e9 + Math.random() * 2e9)}`;
const wrap = (messages: unknown[]) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: '1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', messages } }] }],
});
const text = (from: string, body: string) => ({ id: `wamid.${randomBytes(6).toString('hex')}`, from, type: 'text', text: { body } });
const PNG = (marker: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(marker, 'utf8')]);

describe('reading a code out of a message', () => {
  it('finds a bare code, a code in a sentence, and ignores case and separators', () => {
    assert.deepEqual(codeCandidates('ABCD-2345'), ['ABCD2345']);
    assert.deepEqual(codeCandidates('abcd 2345'), ['ABCD2345']);
    assert.deepEqual(codeCandidates(linkMessage('ABCD-2345')), ['ABCD2345']);
    assert.deepEqual(codeCandidates('Link my account: abcd2345 thanks'), ['ABCD2345']);
  });
  it('finds nothing in ordinary messages, and never tries more than three candidates', () => {
    assert.deepEqual(codeCandidates('lunch 250 at Cafe'), []);
    assert.deepEqual(codeCandidates('hello'), []);
    assert.ok(codeCandidates('ABCD2345 EFGH6789 JKLM2345 NPQR6789 STUV2345').length <= 3);
  });
});

describe('the company WhatsApp number and the Open WhatsApp link', () => {
  const ok = (digits: string) => async () => Response.json({ display_phone_number: digits, id: '1' });
  it('cleans a number to digits and builds a wa.me link with the message encoded', () => {
    assert.equal(digitsOf('+1 555-191-7713'), '15551917713');
    assert.equal(digitsOf('12'), null);
    assert.equal(digitsOf(undefined), null);
    const url = whatsappLinkUrl('15551917713', linkMessage('ABCD-2345'));
    assert.equal(url, 'https://wa.me/15551917713?text=Link%20my%20Expense%20Tracker%20account%3A%20ABCD-2345');
  });
  it('uses WHATSAPP_BUSINESS_NUMBER when set, without calling Meta', async () => {
    resetWhatsappNumberCache();
    let called = 0;
    const n = await whatsappBusinessNumber({ WHATSAPP_BUSINESS_NUMBER: '+91 98765 43210' } as any, async () => (called++, Response.json({})));
    assert.equal(n, '919876543210');
    assert.equal(called, 0);
  });
  it('reads the display number from Meta with the server token, and caches it', async () => {
    resetWhatsappNumberCache();
    const calls: { url: string; auth: string | null }[] = [];
    const f = async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
      return ok('+1 555-191-7713')();
    };
    const env = { WHATSAPP_ACCESS_TOKEN: 'tok', WHATSAPP_PHONE_NUMBER_ID: '123456789012345', WHATSAPP_GRAPH_VERSION: 'v25.0' } as any;
    assert.equal(await whatsappBusinessNumber(env, f), '15551917713');
    assert.equal(await whatsappBusinessNumber(env, f), '15551917713');
    assert.equal(calls.length, 1, 'the second answer came from the cache');
    assert.equal(calls[0].url, 'https://graph.facebook.com/v25.0/123456789012345?fields=display_phone_number');
    assert.equal(calls[0].auth, 'Bearer tok');
  });
  it('answers null, and does not hammer Meta, when Meta refuses or the credentials are missing', async () => {
    resetWhatsappNumberCache();
    assert.equal(await whatsappBusinessNumber({} as any, async () => Response.json({})), null);
    let calls = 0;
    const env = { WHATSAPP_ACCESS_TOKEN: 'tok', WHATSAPP_PHONE_NUMBER_ID: '123456789012345' } as any;
    const refuse = async () => (calls++, new Response('{"error":{"code":190}}', { status: 401 }));
    assert.equal(await whatsappBusinessNumber(env, refuse), null);
    assert.equal(await whatsappBusinessNumber(env, refuse), null);
    assert.equal(calls, 1, 'a failure is remembered for a minute');
    resetWhatsappNumberCache();
  });
});

describe('Connect WhatsApp: linking from the prefilled message (simulated Meta deliveries)', () => {
  let t: Ctx;
  let emp: TestUser;
  const post = async (payload: unknown) => {
    const body = JSON.stringify(payload);
    const res = await fetch(`${t.baseUrl}/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body) }, body });
    return res.status;
  };
  const linkedWhatsapp = async (u: TestUser) => (await t.call('GET', '/corp/channels', u.token)).body.filter((c: any) => c.channel === 'WHATSAPP');

  before(async () => {
    process.env.WHATSAPP_APP_SECRET = SECRET;
    process.env.WHATSAPP_ACCESS_TOKEN = ''; // no real sends from tests
    process.env.WHATSAPP_BUSINESS_NUMBER = '+1 555-191-7713';
    t = await startApp();
    emp = await t.register('LinkEmp');
    await t.createOrg(emp, 'Link Co');
  });
  after(async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    delete process.env.WHATSAPP_BUSINESS_NUMBER;
    await t.prisma.inboundMessage.deleteMany({ where: { organizationId: emp.orgId } });
    await t.close();
  });

  it('gives the app the company number and a link that opens WhatsApp with the code typed, and no credential', async () => {
    const r = await t.call('POST', '/corp/channels/link-code', emp.token, { channel: 'WHATSAPP' });
    assert.equal(r.status, 201);
    assert.equal(r.body.whatsapp.number, '+15551917713');
    assert.equal(r.body.whatsapp.message, `Link my Expense Tracker account: ${r.body.code}`);
    assert.equal(r.body.whatsapp.url, `https://wa.me/15551917713?text=${encodeURIComponent(r.body.whatsapp.message)}`);
    assert.doesNotMatch(JSON.stringify(r.body), /token|secret|EAA/i);
    const slack = await t.call('POST', '/corp/channels/link-code', emp.token, { channel: 'SLACK' });
    assert.equal(slack.body.whatsapp, undefined, 'only WhatsApp gets the WhatsApp details');
  });

  it('links the phone that sends the prefilled message, then shows it masked and lets the employee disconnect it', async () => {
    const from = phone();
    const r = await t.call('POST', '/corp/channels/link-code', emp.token, { channel: 'WHATSAPP' });
    assert.equal(await post(wrap([text(from, r.body.whatsapp.message)])), 200);
    const rows = await linkedWhatsapp(emp);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].account, `••••${from.slice(-4)}`, 'only the last four digits are shown');
    assert.doesNotMatch(JSON.stringify(rows), new RegExp(from));
    const gone = await t.call('DELETE', `/corp/channels/${rows[0].id}`, emp.token);
    assert.equal(gone.status, 204);
    assert.equal((await linkedWhatsapp(emp)).length, 0);
  });

  it('refuses a reused code, an expired code, a wrong code and a code from the wrong channel', async () => {
    const a = phone();
    const b = phone();
    const r = await t.call('POST', '/corp/channels/link-code', emp.token, { channel: 'WHATSAPP' });
    await post(wrap([text(a, r.body.whatsapp.message)]));
    await post(wrap([text(b, r.body.whatsapp.message)])); // the same code again, from another phone
    const rows = await linkedWhatsapp(emp);
    assert.equal(rows.length, 1, 'a code works once');
    await t.call('DELETE', `/corp/channels/${rows[0].id}`, emp.token);

    const exp = await t.call('POST', '/corp/channels/link-code', emp.token, { channel: 'WHATSAPP' });
    await t.prisma.channelLinkCode.updateMany({ where: { memberId: emp.memberId, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await post(wrap([text(phone(), exp.body.whatsapp.message)]));
    assert.equal((await linkedWhatsapp(emp)).length, 0, 'an expired code does nothing');

    await t.call('POST', '/corp/channels/link-code', emp.token, { channel: 'WHATSAPP' });
    await post(wrap([text(phone(), 'Link my Expense Tracker account: ZZZZ-9999')]));
    assert.equal((await linkedWhatsapp(emp)).length, 0, 'a wrong code does nothing');

    const slackCode = await t.call('POST', '/corp/channels/link-code', emp.token, { channel: 'SLACK' });
    await post(wrap([text(phone(), `Link my account: ${slackCode.body.code}`)]));
    assert.equal((await linkedWhatsapp(emp)).length, 0, 'a Slack code cannot link a WhatsApp number');
  });

  it('links the employee who made the code, in that organisation only, never someone else', async () => {
    const stranger = await t.register('LinkOther');
    await t.createOrg(stranger, 'Other Link Co');
    const from = phone();
    const r = await t.call('POST', '/corp/channels/link-code', emp.token, { channel: 'WHATSAPP' });
    await post(wrap([text(from, r.body.whatsapp.message)]));
    assert.equal((await linkedWhatsapp(stranger)).length, 0, 'the other organisation sees nothing');
    const mine = await linkedWhatsapp(emp);
    assert.equal(mine.length, 1);
    assert.equal((await t.call('DELETE', `/corp/channels/${mine[0].id}`, stranger.token)).status, 404, 'and cannot disconnect it');
    await t.call('DELETE', `/corp/channels/${mine[0].id}`, emp.token);
  });
});

describe('chat commands added with the connect flow (simulator)', () => {
  let t: Ctx;
  let emp: TestUser;
  const stamp = randomBytes(4).toString('hex');
  const number = `+9198${stamp}`.slice(0, 14);
  let seq = 0;
  const send = async (textBody?: string, file?: Buffer) => {
    const r = await t.call('POST', '/dev/simulate', null, {
      externalId: number,
      text: textBody,
      fileBase64: file?.toString('base64'),
      filename: file ? 'receipt.png' : undefined,
      messageId: `lf-${stamp}-${++seq}`,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (r.body.replies as string[]).join('\n');
  };

  before(async () => {
    process.env.AI_PROVIDER = 'fake';
    process.env.ENABLE_DEV_SIMULATOR = 'true';
    t = await startApp();
    emp = await t.register('CmdEmp');
    await t.createOrg(emp, 'Cmd Co');
    await t.call('POST', '/corp/accounts', emp.token, { code: '6100', name: 'Travel', description: 'Taxi, cab, Uber, Ola, flights' });
    const c = await t.call('POST', '/corp/channels/link-code', emp.token, { channel: 'CONSOLE' });
    await send(c.body.code);
  });
  after(async () => {
    await t.prisma.inboundMessage.deleteMany({ where: { organizationId: emp.orgId } });
    await t.prisma.conversationState.deleteMany({ where: { organizationId: emp.orgId } });
    process.env.ENABLE_DEV_SIMULATOR = 'false';
    await t.close();
  });

  it('"details" shows the waiting expense again, and says so when nothing is waiting', async () => {
    assert.match(await send('details'), /nothing waiting/i);
    const first = await send(undefined, PNG('taxi receipt details check'));
    assert.match(first, /Metro Taxi Service/);
    const again = await send('details');
    assert.match(again, /Metro Taxi Service/);
    assert.match(again, /Reply YES to submit/);
    assert.match(await send('no'), /Cancelled/);
  });

  it('a second receipt while the first is unconfirmed says what happens to the first, and never submits either', async () => {
    await send(undefined, PNG('taxi receipt first pending'));
    const second = await send(undefined, PNG('taxi receipt second pending'));
    assert.match(second, /earlier expense/i);
    assert.match(second, /Metro Taxi Service/);
    const rows = await t.prisma.expense.findMany({ where: { submitterId: emp.memberId, status: 'NEEDS_CONFIRMATION' } });
    assert.ok(rows.length >= 2, 'the first draft is kept, not lost');
    assert.equal(await t.prisma.expense.count({ where: { submitterId: emp.memberId, status: { in: ['PENDING_MANAGER_APPROVAL', 'PENDING_FINANCE_APPROVAL', 'APPROVED'] } } }), 0, 'nothing was submitted without a YES');
    assert.match(await send('no'), /Cancelled/);
  });
});

describe('a message we could not deliver is recorded as not delivered (simulated Meta status reports)', () => {
  const status = (id: string, to: string, st: string, errors?: unknown[]) => ({ id, status: st, recipient_id: to, timestamp: '1', ...(errors ? { errors } : {}) });
  const wrapStatuses = (statuses: unknown[]) => ({
    object: 'whatsapp_business_account',
    entry: [{ id: '1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', statuses } }] }],
  });
  const locked = [{ code: 131031, title: 'Business Account locked', message: 'Business Account locked', error_data: { details: 'Business account has been locked.' } }];

  it('keeps only failed reports, with the code, and ignores sent, delivered, read and malformed ones', () => {
    const out = normalizeWhatsAppStatuses(
      wrapStatuses([status('a', '919000000001', 'failed', locked), status('b', '919000000001', 'delivered'), status('c', '919000000001', 'read'), status('d', '919000000001', 'sent'), status('e', 'bad', 'failed', locked)]),
    );
    assert.deepEqual(out, [{ messageId: 'a', recipient: '+919000000001', code: 131031, title: 'Business Account locked' }]);
    assert.deepEqual(normalizeWhatsAppStatuses({ object: 'page' }), []);
  });

  let t: Ctx;
  let emp: TestUser;
  const from = phone();
  const post = async (payload: unknown) => {
    const body = JSON.stringify(payload);
    return (await fetch(`${t.baseUrl}/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body) }, body })).status;
  };
  const audits = (action: string) => t.prisma.auditLog.findMany({ where: { organizationId: emp.orgId, action } });

  before(async () => {
    process.env.WHATSAPP_APP_SECRET = SECRET;
    process.env.WHATSAPP_ACCESS_TOKEN = ''; // every send fails, as it does while Meta refuses us
    t = await startApp();
    emp = await t.register('FailEmp');
    await t.createOrg(emp, 'Fail Co');
    const code = await t.call('POST', '/corp/channels/link-code', emp.token, { channel: 'WHATSAPP' });
    await post(wrap([text(from, code.body.code)]));
  });
  after(async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    await t.prisma.inboundMessage.deleteMany({ where: { organizationId: emp.orgId } });
    await t.prisma.conversationState.deleteMany({ where: { organizationId: emp.orgId } });
    await t.close();
  });

  it('a failed delivery report for a linked employee is audited with the code, and answered 200', async () => {
    assert.equal(await post(wrapStatuses([status('wamid.OUT1', from, 'failed', locked)])), 200);
    const rows = await audits('channel.delivery_failed');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].after.code, 131031);
    assert.equal(rows[0].after.masked, `••••${from.slice(-4)}`);
    assert.doesNotMatch(JSON.stringify(rows[0]), new RegExp(from), 'the full number is not written to the log');
  });

  it('a report for someone who is not an employee is ignored, and delivered or read reports record nothing', async () => {
    const before = (await audits('channel.delivery_failed')).length;
    assert.equal(await post(wrapStatuses([status('wamid.OUT2', phone(), 'failed', locked), status('wamid.OUT3', from, 'delivered'), status('wamid.OUT4', from, 'read')])), 200);
    assert.equal((await audits('channel.delivery_failed')).length, before);
  });

  it('when our reply cannot be sent, the reply is still stored, nothing breaks, and the audit log says it was not sent', async () => {
    const msg = text(from, 'help');
    assert.equal(await post(wrap([msg])), 200);
    const row = await t.prisma.inboundMessage.findFirst({ where: { channel: 'WHATSAPP', providerMessageId: msg.id } });
    assert.equal(row.memberId, emp.memberId);
    const said = await processMessage(row.id); // the send fails: there is no access token
    assert.ok(said.length > 0 && /receipt/i.test(said.join(' ')), 'the help text was still produced');
    const stored = await t.prisma.inboundMessage.findUnique({ where: { id: row.id } });
    assert.deepEqual(stored.replies, said, 'what we tried to say is kept');
    const rows = await audits('channel.reply_not_sent');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].entityId, row.id);
    assert.match(rows[0].after.reason, /WHATSAPP_ACCESS_TOKEN/);
    assert.equal(await t.prisma.expense.count({ where: { submitterId: emp.memberId } }), 0, 'no expense was created or lost by the failure');
  });
});
