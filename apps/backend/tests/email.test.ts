import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmailAdapter,
  isAutomaticMail,
  normalizeEmail,
  pickAttachment,
  pickText,
  pollInbox,
  readEmailConfig,
  senderVerified,
  type EmailConfig,
  type GraphMessage,
} from '../src/channels/email';
import type { NormalizedMessage } from '../src/channels/types';

const CFG: EmailConfig = { tenantId: 't', clientId: 'c', clientSecret: 's', inbox: 'expenses@corp.test', requireSenderAuth: true, pollSeconds: 60 };
const AUTH_PASS = { name: 'Authentication-Results', value: 'spf=pass smtp.mailfrom=corp.test; dkim=pass header.d=corp.test; dmarc=pass action=none header.from=corp.test' };

const mail = (over: Partial<GraphMessage> = {}): GraphMessage => ({
  id: 'AAA1',
  internetMessageId: '<msg-1@corp.test>',
  subject: 'Lunch receipt',
  bodyPreview: 'lunch 250 at Cafe',
  hasAttachments: false,
  from: { emailAddress: { address: 'Asha.Rao@Corp.test' } },
  internetMessageHeaders: [AUTH_PASS],
  attachments: [],
  ...over,
});
const jpeg = { id: 'att1', name: 'bill.jpg', contentType: 'image/jpeg', size: 1000, isInline: false, '@odata.type': '#microsoft.graph.fileAttachment' };

describe('email settings', () => {
  it('is off unless the inbox and the Entra values are all present', () => {
    assert.equal(readEmailConfig({}), null);
    assert.equal(readEmailConfig({ EMAIL_INBOX: 'expenses@corp.test' }), null);
    const on = readEmailConfig({ EMAIL_INBOX: 'Expenses@Corp.test', ENTRA_TENANT_ID: 't', ENTRA_CLIENT_ID: 'c', ENTRA_CLIENT_SECRET: 's' });
    assert.equal(on?.inbox, 'expenses@corp.test');
    assert.equal(on?.requireSenderAuth, true);
    assert.equal(on?.pollSeconds, 60);
  });
  it('can relax sender authentication and set a poll interval of at least 15 seconds', () => {
    const base = { EMAIL_INBOX: 'e@corp.test', ENTRA_TENANT_ID: 't', ENTRA_CLIENT_ID: 'c', ENTRA_CLIENT_SECRET: 's' };
    assert.equal(readEmailConfig({ ...base, EMAIL_REQUIRE_SENDER_AUTH: 'false' })?.requireSenderAuth, false);
    assert.equal(readEmailConfig({ ...base, EMAIL_POLL_SECONDS: '5' })?.pollSeconds, 60);
    assert.equal(readEmailConfig({ ...base, EMAIL_POLL_SECONDS: '30' })?.pollSeconds, 30);
  });
});

describe('email sender checks', () => {
  it('accepts a message the server authenticated and refuses one it did not', () => {
    assert.equal(senderVerified(mail()), true);
    assert.equal(senderVerified(mail({ internetMessageHeaders: [] })), false, 'no header means not verified');
    assert.equal(senderVerified(mail({ internetMessageHeaders: [{ name: 'Authentication-Results', value: 'spf=fail; dkim=none; dmarc=fail' }] })), false);
    assert.equal(senderVerified(mail({ internetMessageHeaders: [{ name: 'Authentication-Results', value: 'spf=pass; dmarc=fail' }] })), false, 'any failure refuses');
    assert.equal(senderVerified(mail({ internetMessageHeaders: [{ name: 'Authentication-Results', value: 'spf=none; dkim=none' }] })), false, 'a pass is required');
  });
  it('recognises automatic mail so replies can never loop', () => {
    const h = (name: string, value: string) => mail({ internetMessageHeaders: [AUTH_PASS, { name, value }] });
    assert.equal(isAutomaticMail(mail(), 'asha@corp.test'), false);
    assert.equal(isAutomaticMail(h('Auto-Submitted', 'auto-replied'), 'asha@corp.test'), true);
    assert.equal(isAutomaticMail(h('Auto-Submitted', 'no'), 'asha@corp.test'), false);
    assert.equal(isAutomaticMail(h('Precedence', 'bulk'), 'asha@corp.test'), true);
    assert.equal(isAutomaticMail(h('List-Id', '<team.corp.test>'), 'asha@corp.test'), true);
    assert.equal(isAutomaticMail(h('X-Auto-Response-Suppress', 'All'), 'asha@corp.test'), true);
    assert.equal(isAutomaticMail(mail({ subject: 'Automatic reply: Lunch' }), 'asha@corp.test'), true);
    assert.equal(isAutomaticMail(mail({ subject: 'Undeliverable: Lunch' }), 'asha@corp.test'), true);
    assert.equal(isAutomaticMail(mail(), 'mailer-daemon@corp.test'), true);
    assert.equal(isAutomaticMail(mail(), 'noreply@corp.test'), true);
  });
});

describe('email text and attachments', () => {
  it('takes a link code from the subject or the first line, otherwise the body', () => {
    assert.equal(pickText('ABCD-2345', 'Hi\nthanks'), 'ABCD-2345');
    assert.equal(pickText('Link me', 'abcd 2345\n--\nAsha'), 'abcd 2345');
    assert.equal(pickText('Lunch', 'lunch 250 at Cafe'), 'lunch 250 at Cafe');
    assert.equal(pickText('Taxi 400', ''), 'Taxi 400', 'subject only');
    assert.equal(pickText('', ''), null);
    assert.equal(pickText('Lunch', 'Dear Sir,\nABCD2345 is the code'), 'Dear Sir,\nABCD2345 is the code', 'a code inside a sentence is not taken');
  });
  it('takes the first real receipt file and ignores inline pictures, other types and huge files', () => {
    assert.equal(pickAttachment([]), null);
    assert.equal(pickAttachment([{ ...jpeg, isInline: true }]), null);
    assert.equal(pickAttachment([{ ...jpeg, contentType: 'application/zip' }]), null);
    assert.equal(pickAttachment([{ ...jpeg, size: 11 * 1024 * 1024 }]), null);
    assert.equal(pickAttachment([{ ...jpeg, '@odata.type': '#microsoft.graph.itemAttachment' }]), null);
    const pdf = { ...jpeg, id: 'att2', name: 'bill.pdf', contentType: 'application/pdf' };
    assert.equal(pickAttachment([{ ...jpeg, isInline: true }, pdf, jpeg])?.id, 'att2');
  });
});

describe('email message to pipeline message', () => {
  it('keys the sender by lower-case address and the message by its internet message id', () => {
    const out = normalizeEmail(mail({ hasAttachments: true, attachments: [jpeg] }), CFG);
    assert.equal(out.kind, 'message');
    if (out.kind !== 'message') return;
    assert.equal(out.message.channel, 'EMAIL');
    assert.equal(out.message.externalId, 'asha.rao@corp.test');
    assert.equal(out.message.providerMessageId, '<msg-1@corp.test>');
    assert.equal(out.message.text, 'lunch 250 at Cafe');
    assert.deepEqual(out.message.attachment, { mimeType: 'image/jpeg', filename: 'bill.jpg', ref: { messageId: 'AAA1', attachmentId: 'att1' } });
  });
  it('falls back to the Graph id when there is no internet message id', () => {
    const out = normalizeEmail(mail({ internetMessageId: null }), CFG);
    assert.equal(out.kind === 'message' && out.message.providerMessageId, 'AAA1');
  });
  it('skips with a reason: no sender, own mail, automatic mail, unverified sender', () => {
    const reason = (m: GraphMessage, own: string[] = []) => {
      const o = normalizeEmail(m, CFG, own);
      return o.kind === 'skip' ? o.reason : 'message';
    };
    assert.equal(reason(mail({ from: null })), 'no-sender');
    assert.equal(reason(mail({ from: { emailAddress: { address: 'expenses@corp.test' } } })), 'own-mail');
    assert.equal(reason(mail({ from: { emailAddress: { address: 'No-Reply@corp.test' } } }), ['no-reply@corp.test']), 'own-mail');
    assert.equal(reason(mail({ subject: 'Out of office' })), 'automatic');
    assert.equal(reason(mail({ internetMessageHeaders: [] })), 'sender-not-verified');
  });
  it('lets unverified mail through only when authentication is not required', () => {
    const out = normalizeEmail(mail({ internetMessageHeaders: [] }), { ...CFG, requireSenderAuth: false });
    assert.equal(out.kind, 'message');
  });
});

/** A fake Microsoft Graph: sign-in, the inbox list, attachment lists, marking read, and attachment downloads. */
function fakeGraph(messages: GraphMessage[], files: Record<string, { contentType: string; bytes: Buffer }> = {}) {
  const read: string[] = [];
  const calls: string[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push(`${init?.method ?? 'GET'} ${url.replace(/\?.*$/, '')}`);
    if (url.includes('/oauth2/v2.0/token')) return json(200, { access_token: 'tok', expires_in: 3600 });
    const patch = url.match(/\/messages\/([^/?]+)$/);
    if (init?.method === 'PATCH' && patch) {
      read.push(decodeURIComponent(patch[1]));
      return json(200, {});
    }
    const list = url.match(/\/messages\/([^/?]+)\/attachments\?/);
    if (list) {
      const m = messages.find((x) => x.id === decodeURIComponent(list[1]));
      return json(200, { value: m?.attachments ?? [] });
    }
    const one = url.match(/\/messages\/([^/?]+)\/attachments\/([^/?]+)$/);
    if (one) {
      const f = files[`${decodeURIComponent(one[1])}/${decodeURIComponent(one[2])}`];
      return f ? json(200, { contentBytes: f.bytes.toString('base64'), contentType: f.contentType }) : json(404, { error: { code: 'ErrorItemNotFound' } });
    }
    if (url.includes('/mailFolders/inbox/messages')) return json(200, { value: messages.map((m) => ({ ...m, attachments: undefined })) });
    return json(404, {});
  };
  return { fetchImpl, read, calls };
}

describe('reading the inbox', () => {
  it('hands good mail to the pipeline, ignores automatic mail, and marks both as read', async () => {
    const good = mail({ id: 'G1', hasAttachments: true, attachments: [jpeg] });
    const auto = mail({ id: 'A1', internetMessageId: '<auto@x>', subject: 'Automatic reply: hi' });
    const g = fakeGraph([good, auto]);
    const got: NormalizedMessage[] = [];
    const r = await pollInbox(CFG, async (m) => void got.push(m), g.fetchImpl, ['noreply@corp.test']);
    assert.deepEqual({ seen: r.seen, accepted: r.accepted, skipped: r.skipped }, { seen: 2, accepted: 1, skipped: { automatic: 1 } });
    assert.equal(got.length, 1);
    assert.deepEqual((got[0].attachment as any).ref, { messageId: 'G1', attachmentId: 'att1' });
    assert.deepEqual(g.read.sort(), ['A1', 'G1']);
  });
  it('leaves a message unread when the pipeline could not take it, so the next pass retries', async () => {
    const g = fakeGraph([mail({ id: 'G2' })]);
    const r = await pollInbox(CFG, async () => { throw new Error('database down'); }, g.fetchImpl);
    assert.equal(r.accepted, 0);
    assert.deepEqual(g.read, []);
  });
  it('reports a Graph failure instead of swallowing it', async () => {
    const failing = async (url: string) =>
      url.includes('/oauth2/') ? new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 }) : new Response(JSON.stringify({ error: { code: 'ErrorAccessDenied' } }), { status: 403 });
    await assert.rejects(pollInbox(CFG, async () => undefined, failing as any), /could not read the inbox \(403: ErrorAccessDenied\)/);
  });
});

describe('email adapter', () => {
  type Send = (to: string, subject: string, text: string) => Promise<boolean>;
  const adapterFor = (g: ReturnType<typeof fakeGraph>, send: Send = async () => true) => createEmailAdapter(() => CFG, send, g.fetchImpl);
  it('downloads an attachment by message and attachment id', async () => {
    const bytes = Buffer.from('%PDF-1.4 test');
    const g = fakeGraph([], { 'G1/att9': { contentType: 'application/pdf', bytes } });
    assert.deepEqual(await adapterFor(g).fetchAttachment({ messageId: 'G1', attachmentId: 'att9' }), bytes);
  });
  it('refuses a bad reference, a wrong type and a missing file', async () => {
    const g = fakeGraph([], { 'G1/zip': { contentType: 'application/zip', bytes: Buffer.from('x') } });
    await assert.rejects(adapterFor(g).fetchAttachment({}), /no valid reference/);
    await assert.rejects(adapterFor(g).fetchAttachment({ messageId: 'G1', attachmentId: 'zip' }), /Unsupported/);
    await assert.rejects(adapterFor(g).fetchAttachment({ messageId: 'G1', attachmentId: 'nope' }), /attachment download failed \(404\)/);
  });
  it('sends a reply as email and reports a refusal', async () => {
    const sent: string[][] = [];
    const g = fakeGraph([]);
    await adapterFor(g, async (to: string, s: string, t: string) => (sent.push([to, s, t]), true)).send('asha@corp.test', 'Done');
    assert.deepEqual(sent, [['asha@corp.test', 'Expense Tracker', 'Done']]);
    await assert.rejects(adapterFor(g, async () => false).send('asha@corp.test', 'Done'), /not accepted/);
  });
});
