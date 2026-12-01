import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'crypto';
import { startApp, type Ctx, type TestUser } from './helpers';
import { createSlackAdapter, normalizeSlackEvent, verifySlackSignature } from '../src/channels/slack';

const SECRET = 'test-signing-secret';
const sign = (body: string, ts: number, secret = SECRET) => `v0=${createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex')}`;
const now = () => Math.floor(Date.now() / 1000);
const dm = (over: Record<string, unknown> = {}, eventId = `Ev${randomBytes(4).toString('hex')}`) => ({
  type: 'event_callback',
  event_id: eventId,
  event: { type: 'message', channel_type: 'im', channel: 'D1', user: 'U123ABC', text: 'hello', ts: '1.1', ...over },
});

describe('slack signature', () => {
  const body = '{"a":1}';
  it('accepts a correct signature', () => assert.equal(verifySlackSignature(SECRET, String(now()), sign(body, now()), body), true));
  it('rejects a tampered body', () => assert.equal(verifySlackSignature(SECRET, String(now()), sign(body, now()), body + ' '), false));
  it('rejects a wrong secret', () => assert.equal(verifySlackSignature(SECRET, String(now()), sign(body, now(), 'other'), body), false));
  it('rejects an old timestamp even when the signature is right', () => {
    const old = now() - 600;
    assert.equal(verifySlackSignature(SECRET, String(old), sign(body, old), body), false);
  });
  it('rejects missing headers and a garbage timestamp', () => {
    assert.equal(verifySlackSignature(SECRET, undefined, undefined, body), false);
    assert.equal(verifySlackSignature(SECRET, 'abc', 'v0=00', body), false);
  });
});

describe('slack event normalising', () => {
  it('turns a direct message into a normalised message keyed by the event id', () => {
    const m = normalizeSlackEvent(dm({}, 'EvX'))!;
    assert.deepEqual([m.channel, m.externalId, m.providerMessageId, m.text], ['SLACK', 'U123ABC', 'EvX', 'hello']);
  });
  it('ignores channels, bots, edits and non-messages', () => {
    assert.equal(normalizeSlackEvent(dm({ channel_type: 'channel' })), null);
    assert.equal(normalizeSlackEvent(dm({ bot_id: 'B1' })), null);
    assert.equal(normalizeSlackEvent(dm({ subtype: 'message_changed' })), null);
    assert.equal(normalizeSlackEvent({ type: 'event_callback', event: { type: 'reaction_added' } }), null);
  });
  it('takes the first receipt-type file and skips other file types', () => {
    const m = normalizeSlackEvent(
      dm({ subtype: 'file_share', text: '', files: [{ mimetype: 'application/zip', url_private: 'https://files.slack.com/z' }, { mimetype: 'image/png', name: 'r.png', url_private_download: 'https://files.slack.com/r' }] }),
    )!;
    assert.equal(m.attachment?.ref.url, 'https://files.slack.com/r');
    assert.equal(m.text, null);
  });
});

describe('slack adapter', () => {
  it('downloads only from Slack and sends the bot token', async () => {
    let seen: { url: string; auth: string | null } | null = null;
    const a = createSlackAdapter(() => 'xoxb-test', async (url, init) => {
      seen = { url, auth: new Headers(init?.headers).get('authorization') };
      return new Response(Buffer.from('bytes'), { status: 200 });
    });
    assert.equal((await a.fetchAttachment({ url: 'https://files.slack.com/f/1' })).toString(), 'bytes');
    assert.equal(seen!.auth, 'Bearer xoxb-test');
    await assert.rejects(a.fetchAttachment({ url: 'https://evil.example.com/f' }), /non-Slack/);
    await assert.rejects(a.fetchAttachment({ url: 'http://files.slack.com/f' }), /non-Slack/);
  });
  it('treats ok:false from Slack as a failure and posts into the DM', async () => {
    let posted: any = null;
    const ok = createSlackAdapter(() => 'xoxb-test', async (_u, init) => {
      posted = JSON.parse(String(init?.body));
      return Response.json({ ok: true });
    });
    await ok.send('U1', 'hi');
    assert.deepEqual(posted, { channel: 'U1', text: 'hi' });
    const bad = createSlackAdapter(() => 'xoxb-test', async () => Response.json({ ok: false, error: 'channel_not_found' }));
    await assert.rejects(bad.send('U1', 'hi'), /channel_not_found/);
    await assert.rejects(createSlackAdapter(() => undefined).send('U1', 'hi'), /not set/);
  });
});

describe('slack webhook', () => {
  let t: Ctx;
  let emp: TestUser;
  const post = async (payload: unknown, opts: { ts?: number; secret?: string; raw?: string } = {}) => {
    const body = opts.raw ?? JSON.stringify(payload);
    const ts = opts.ts ?? now();
    const res = await fetch(`${t.baseUrl}/webhooks/slack`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': String(ts), 'x-slack-signature': sign(body, ts, opts.secret) },
      body,
    });
    return { status: res.status, text: await res.text() };
  };

  before(async () => {
    process.env.SLACK_SIGNING_SECRET = SECRET;
    t = await startApp();
    emp = await t.register('SlackEmp');
    await t.createOrg(emp, 'Slack Co');
  });
  after(async () => {
    delete process.env.SLACK_SIGNING_SECRET;
    await t.close();
  });

  it('answers the URL verification challenge', async () => {
    const r = await post({ type: 'url_verification', challenge: 'abc123' });
    assert.deepEqual([r.status, r.text], [200, 'abc123']);
  });
  it('refuses a bad signature, a stale timestamp and an unsigned request', async () => {
    assert.equal((await post(dm(), { secret: 'wrong' })).status, 401);
    assert.equal((await post(dm(), { ts: now() - 900 })).status, 401);
    const res = await fetch(`${t.baseUrl}/webhooks/slack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
  });
  it('stores a stranger message once, keeps no content, and a retry changes nothing', async () => {
    const payload = dm({ user: `U${randomBytes(4).toString('hex').toUpperCase()}`, text: 'secret words' }, `EvDup${randomBytes(3).toString('hex')}`);
    assert.equal((await post(payload)).status, 200);
    assert.equal((await post(payload)).status, 200); // Slack retry
    const rows = await t.prisma.inboundMessage.findMany({ where: { channel: 'SLACK', providerMessageId: payload.event_id } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].text, null);
    assert.equal(rows[0].status, 'IGNORED');
  });
  it('queues a message from a linked person', async () => {
    const code = await t.call('POST', '/corp/channels/link-code', emp.token, { channel: 'SLACK' });
    assert.equal(code.status, 201);
    const user = `U${randomBytes(4).toString('hex').toUpperCase()}`;
    assert.equal((await post(dm({ user, text: code.body.code }))).status, 200);
    const mine = await t.call('GET', '/corp/channels', emp.token);
    assert.equal(mine.body.filter((c: any) => c.channel === 'SLACK').length, 1);
    const ev = dm({ user, text: 'lunch 250 at Cafe' });
    assert.equal((await post(ev)).status, 200);
    const row = await t.prisma.inboundMessage.findFirst({ where: { channel: 'SLACK', providerMessageId: ev.event_id } });
    assert.equal(row.memberId, emp.memberId);
    assert.equal(row.text, 'lunch 250 at Cafe');
  });
  it('is unavailable (503) when no signing secret is configured', async () => {
    const keep = process.env.SLACK_SIGNING_SECRET;
    process.env.SLACK_SIGNING_SECRET = '';
    assert.equal((await post(dm())).status, 503);
    process.env.SLACK_SIGNING_SECRET = keep;
  });
});
