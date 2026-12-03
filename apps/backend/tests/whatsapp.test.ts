import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'crypto';
import { startApp, type Ctx, type TestUser } from './helpers';
import { createWhatsAppAdapter, normalizeWhatsAppPayload, verifyWhatsAppSignature, whatsappVerifyChallenge } from '../src/channels/whatsapp';

const SECRET = 'test-app-secret';
const VERIFY = 'test-verify-token';
const sign = (body: string, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
const phone = () => `91${Math.floor(7e9 + Math.random() * 2e9)}`;
const wrap = (messages: unknown[]) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: '1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', messages } }] }],
});
const text = (from: string, body: string, id = `wamid.${randomBytes(6).toString('hex')}`) => ({ id, from, type: 'text', text: { body } });

describe('whatsapp signature and verification', () => {
  const body = '{"a":1}';
  it('accepts a correct signature', () => assert.equal(verifyWhatsAppSignature(SECRET, sign(body), body), true));
  it('rejects a tampered body, a wrong secret and a missing header', () => {
    assert.equal(verifyWhatsAppSignature(SECRET, sign(body), body + ' '), false);
    assert.equal(verifyWhatsAppSignature(SECRET, sign(body, 'other'), body), false);
    assert.equal(verifyWhatsAppSignature(SECRET, undefined, body), false);
  });
  it('answers the challenge only for the right token', () => {
    assert.equal(whatsappVerifyChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '123' }, VERIFY), '123');
    assert.equal(whatsappVerifyChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '123' }, VERIFY), null);
    assert.equal(whatsappVerifyChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '1' }, undefined), null);
  });
});

describe('whatsapp payload normalising', () => {
  it('turns a text message into a normalised message keyed by the message id', () => {
    const [m] = normalizeWhatsAppPayload(wrap([text('919876543210', ' lunch 250 ', 'wamid.X')]));
    assert.deepEqual([m.channel, m.externalId, m.providerMessageId, m.text], ['WHATSAPP', '+919876543210', 'wamid.X', 'lunch 250']);
  });
  it('takes an image or a PDF as an attachment and keeps the caption as text', () => {
    const [img, pdf] = normalizeWhatsAppPayload(
      wrap([
        { id: 'w1', from: '919876543210', type: 'image', image: { id: '555111', mime_type: 'image/jpeg', caption: 'taxi' } },
        { id: 'w2', from: '919876543210', type: 'document', document: { id: '555222', mime_type: 'application/pdf', filename: 'bill.pdf' } },
      ]),
    );
    assert.deepEqual(img.attachment?.ref, { mediaId: '555111' });
    assert.equal(img.text, 'taxi');
    assert.equal(pdf.attachment?.filename, 'bill.pdf');
    assert.equal(pdf.text, null);
  });
  it('skips delivery statuses and reactions, and passes unusable types through without a file', () => {
    assert.deepEqual(normalizeWhatsAppPayload({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { statuses: [{ id: 'x' }] } }] }] }), []);
    assert.deepEqual(normalizeWhatsAppPayload(wrap([{ id: 'r', from: '919876543210', type: 'reaction', reaction: { emoji: 'x' } }])), []);
    const [voice, zip] = normalizeWhatsAppPayload(
      wrap([
        { id: 'a', from: '919876543210', type: 'audio', audio: { id: '1' } },
        { id: 'b', from: '919876543210', type: 'document', document: { id: '2', mime_type: 'application/zip' } },
      ]),
    );
    assert.equal(voice.attachment ?? null, null);
    assert.equal(zip.attachment ?? null, null);
  });
  it('ignores other objects and malformed senders', () => {
    assert.deepEqual(normalizeWhatsAppPayload({ object: 'page' }), []);
    assert.deepEqual(normalizeWhatsAppPayload(wrap([text('not-a-number', 'hi')])), []);
  });
});

describe('whatsapp adapter', () => {
  const cfg = () => ({ accessToken: 'tok', phoneNumberId: '123456789012345', graphVersion: 'v25.0' });
  /** These tests are about the request itself, so the send pause (which reads the shared audit log) is switched off. */
  const open = async () => undefined;
  it('sends a text message to the digits of the number with the bearer token, and returns Meta\'s message id', async () => {
    let call: { url: string; auth: string | null; body: any } | null = null;
    const a = createWhatsAppAdapter(
      cfg,
      async (url, init) => {
        call = { url, auth: new Headers(init?.headers).get('authorization'), body: JSON.parse(String(init?.body)) };
        return Response.json({ messages: [{ id: 'wamid.OUT' }] });
      },
      open,
    );
    assert.equal(await a.send('+919876543210', 'hi'), 'wamid.OUT');
    assert.equal(call!.url, 'https://graph.facebook.com/v25.0/123456789012345/messages');
    assert.equal(call!.auth, 'Bearer tok');
    assert.equal(call!.body.to, '919876543210');
    assert.equal(call!.body.text.body, 'hi');
    const bad = createWhatsAppAdapter(cfg, async () => Response.json({ error: { code: 131047 } }, { status: 400 }), open);
    await assert.rejects(bad.send('+919876543210', 'hi'), /131047/);
    await assert.rejects(createWhatsAppAdapter(() => ({})).send('+91', 'hi'), /not set/);
  });
  it('downloads media in two steps and sends the token only to Meta hosts', async () => {
    const seen: string[] = [];
    const a = createWhatsAppAdapter(cfg, async (url) => {
      seen.push(url);
      if (url.includes('graph.facebook.com')) return Response.json({ url: 'https://lookaside.fbcdn.net/m/1', mime_type: 'image/jpeg', file_size: 5 });
      return new Response(Buffer.from('bytes'), { status: 200 });
    });
    assert.equal((await a.fetchAttachment({ mediaId: '555111' })).toString(), 'bytes');
    assert.equal(seen.length, 2);
    const evil = createWhatsAppAdapter(cfg, async () => Response.json({ url: 'https://evil.example.com/x', mime_type: 'image/jpeg' }));
    await assert.rejects(evil.fetchAttachment({ mediaId: '555111' }), /non-Meta/);
    const zip = createWhatsAppAdapter(cfg, async () => Response.json({ url: 'https://x.fbcdn.net/z', mime_type: 'application/zip' }));
    await assert.rejects(zip.fetchAttachment({ mediaId: '555111' }), /Unsupported/);
    await assert.rejects(a.fetchAttachment({ mediaId: '../etc' }), /media id/);
  });
  it('accepts the host Meta really serves media from (lookaside.fbsbx.com), and only that exact host under fbsbx.com', async () => {
    const real = createWhatsAppAdapter(cfg, async (url) => {
      if (url.includes('graph.facebook.com')) return Response.json({ url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1&ext=2&hash=3', mime_type: 'image/jpeg', file_size: 5 });
      return new Response(Buffer.from('photo'), { status: 200 });
    });
    assert.equal((await real.fetchAttachment({ mediaId: '555111' })).toString(), 'photo');
    for (const bad of ['https://evil.fbsbx.com/x', 'https://fbsbx.com/x', 'https://lookaside.fbsbx.com.evil.example/x', 'http://lookaside.fbsbx.com/x']) {
      const a = createWhatsAppAdapter(cfg, async () => Response.json({ url: bad, mime_type: 'image/jpeg', file_size: 5 }));
      await assert.rejects(a.fetchAttachment({ mediaId: '555111' }), /non-Meta/, bad);
    }
  });
});

describe('whatsapp webhook', () => {
  let t: Ctx;
  let emp: TestUser;
  const post = async (payload: unknown, opts: { secret?: string; raw?: string } = {}) => {
    const body = opts.raw ?? JSON.stringify(payload);
    const res = await fetch(`${t.baseUrl}/webhooks/whatsapp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body, opts.secret) },
      body,
    });
    return { status: res.status, text: await res.text() };
  };

  before(async () => {
    process.env.WHATSAPP_APP_SECRET = SECRET;
    process.env.WHATSAPP_VERIFY_TOKEN = VERIFY;
    process.env.WHATSAPP_ACCESS_TOKEN = ''; // no real sends from tests
    t = await startApp();
    emp = await t.register('WaEmp');
    await t.createOrg(emp, 'WhatsApp Co');
  });
  after(async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    delete process.env.WHATSAPP_VERIFY_TOKEN;
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    await t.close();
  });

  it('answers the verification GET only with the right token', async () => {
    const ok = await fetch(`${t.baseUrl}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=987`);
    assert.deepEqual([ok.status, await ok.text()], [200, '987']);
    const bad = await fetch(`${t.baseUrl}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=987`);
    assert.equal(bad.status, 403);
  });
  it('refuses a bad signature and an unsigned request', async () => {
    assert.equal((await post(wrap([text(phone(), 'hi')]), { secret: 'wrong' })).status, 401);
    const res = await fetch(`${t.baseUrl}/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
  });
  it('stores a stranger message once, keeps no content, and a Meta retry changes nothing', async () => {
    const m = text(phone(), 'secret words');
    assert.equal((await post(wrap([m]))).status, 200);
    assert.equal((await post(wrap([m]))).status, 200); // retry of the same delivery
    const rows = await t.prisma.inboundMessage.findMany({ where: { channel: 'WHATSAPP', providerMessageId: m.id } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].text, null);
    assert.equal(rows[0].status, 'IGNORED');
  });
  it('links a phone with a one-time code, refuses a second person for the same phone, then queues messages', async () => {
    const from = phone();
    const code = await t.call('POST', '/corp/channels/link-code', emp.token, { channel: 'WHATSAPP' });
    assert.equal(code.status, 201);
    assert.equal((await post(wrap([text(from, code.body.code)]))).status, 200);
    const mine = await t.call('GET', '/corp/channels', emp.token);
    assert.equal(mine.body.filter((c: any) => c.channel === 'WHATSAPP').length, 1);

    const other = await t.register('WaOther');
    await t.createOrg(other, 'Other Co');
    const code2 = await t.call('POST', '/corp/channels/link-code', other.token, { channel: 'WHATSAPP' });
    await post(wrap([text(from, code2.body.code)]));
    const theirs = await t.call('GET', '/corp/channels', other.token);
    assert.equal(theirs.body.filter((c: any) => c.channel === 'WHATSAPP').length, 0);

    const ev = text(from, 'lunch 250 at Cafe');
    assert.equal((await post(wrap([ev]))).status, 200);
    const row = await t.prisma.inboundMessage.findFirst({ where: { channel: 'WHATSAPP', providerMessageId: ev.id } });
    assert.equal(row.memberId, emp.memberId);
    assert.equal(row.text, 'lunch 250 at Cafe');
    assert.equal((await post(wrap([ev]))).status, 200);
    assert.equal(await t.prisma.inboundMessage.count({ where: { channel: 'WHATSAPP', providerMessageId: ev.id } }), 1);

    const img = { id: `wamid.${randomBytes(5).toString('hex')}`, from, type: 'image', image: { id: '777888', mime_type: 'image/png' } };
    await post(wrap([img]));
    const imgRow = await t.prisma.inboundMessage.findFirst({ where: { channel: 'WHATSAPP', providerMessageId: img.id } });
    assert.deepEqual((imgRow.attachmentRef as any).ref, { mediaId: '777888' });
  });
  it('is unavailable (503) when no app secret is configured', async () => {
    const keep = process.env.WHATSAPP_APP_SECRET;
    process.env.WHATSAPP_APP_SECRET = '';
    assert.equal((await post(wrap([text(phone(), 'hi')]))).status, 503);
    process.env.WHATSAPP_APP_SECRET = keep;
  });
});
