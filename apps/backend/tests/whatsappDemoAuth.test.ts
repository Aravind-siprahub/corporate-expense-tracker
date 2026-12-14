// Backend-authorised demo number (POC): no linking step for that one number, nobody else gets in.
// Signed-webhook deliveries here are SIMULATED Meta messages, not real WhatsApp.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'crypto';
import { startApp, type Ctx, type TestUser } from './helpers';
import { demoConfig } from '../src/channels/demoAuth';

const SECRET = 'test-app-secret';
const sign = (body: string) => `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
const wrap = (messages: unknown[]) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: '1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', messages } }] }],
});
const text = (from: string, body: string) => ({ id: `wamid.${randomBytes(6).toString('hex')}`, from, type: 'text', text: { body } });
const demoDigits = () => `91${Math.floor(7e9 + Math.random() * 2e9)}`;

describe('demoConfig', () => {
  it('needs both values, a real-looking number, and is off in production unless allowed', () => {
    assert.equal(demoConfig({} as any), null);
    assert.equal(demoConfig({ WHATSAPP_DEMO_NUMBER: '+919876543210' } as any), null);
    assert.equal(demoConfig({ WHATSAPP_DEMO_EMAIL: 'a@b.test' } as any), null);
    assert.deepEqual(demoConfig({ WHATSAPP_DEMO_NUMBER: '+91 98765-43210', WHATSAPP_DEMO_EMAIL: ' A@B.test ' } as any), { number: '+919876543210', email: 'a@b.test' });
    assert.equal(demoConfig({ WHATSAPP_DEMO_NUMBER: '+919876543210', WHATSAPP_DEMO_EMAIL: 'a@b.test', NODE_ENV: 'production' } as any), null);
  });
});

describe('demo number needs no linking (simulated Meta deliveries)', () => {
  let t: Ctx;
  let demo: TestUser;
  let other: TestUser;
  let number: string;
  const post = async (payload: unknown) => {
    const body = JSON.stringify(payload);
    const res = await fetch(`${t.baseUrl}/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body) }, body });
    return res.status;
  };

  before(async () => {
    process.env.WHATSAPP_APP_SECRET = SECRET;
    process.env.WHATSAPP_ACCESS_TOKEN = ''; // no real sends from tests
    t = await startApp();
    demo = await t.register('DemoEmp');
    other = await t.register('OtherEmp');
    await t.createOrg(demo, 'Demo Co');
    await t.addMember(demo, other, 'EMPLOYEE');
    number = demoDigits();
    process.env.WHATSAPP_DEMO_NUMBER = `+${number}`;
    process.env.WHATSAPP_DEMO_EMAIL = demo.email;
  });
  after(async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    delete process.env.WHATSAPP_DEMO_NUMBER;
    delete process.env.WHATSAPP_DEMO_EMAIL;
    await t.prisma.inboundMessage.deleteMany({ where: { organizationId: demo.orgId } });
    await t.close();
  });

  it('shows the demo employee as connected and managed, and refuses to disconnect it', async () => {
    const rows = (await t.call('GET', '/corp/channels', demo.token)).body.filter((c: any) => c.channel === 'WHATSAPP');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].managed, true);
    assert.equal(rows[0].account, `••••${number.slice(-4)}`);
    assert.doesNotMatch(JSON.stringify(rows), new RegExp(number));
    assert.equal((await t.call('DELETE', `/corp/channels/${rows[0].id}`, demo.token)).status, 409);
  });

  it('does not link the demo number to anyone else, and others still see nothing connected', async () => {
    const rows = (await t.call('GET', '/corp/channels', other.token)).body.filter((c: any) => c.channel === 'WHATSAPP');
    assert.equal(rows.length, 0);
  });

  it('accepts a message from the demo number as the demo employee, with an audit entry', async () => {
    assert.equal(await post(wrap([text(number, 'lunch 250 at Cafe')])), 200);
    const msg = await t.prisma.inboundMessage.findFirst({ where: { externalIdHash: { not: '' }, memberId: demo.memberId, channel: 'WHATSAPP' } });
    assert.ok(msg, 'the message was kept for the demo employee');
    assert.notEqual(msg.status, 'IGNORED');
    const log = await t.prisma.auditLog.findFirst({ where: { organizationId: demo.orgId, action: 'channel.demo_authorised' } });
    assert.ok(log);
  });

  it('treats every other number as a stranger: nothing kept, no employee attached', async () => {
    const stranger = demoDigits();
    assert.equal(await post(wrap([text(stranger, 'lunch 999 at Cafe')])), 200);
    const msgs = await t.prisma.inboundMessage.findMany({ where: { externalIdMasked: `••••${stranger.slice(-4)}` } });
    assert.ok(msgs.length >= 1);
    assert.ok(msgs.every((m: any) => m.status === 'IGNORED' && m.memberId === null && m.text === null));
    assert.equal(await t.prisma.channelIdentity.count({ where: { externalId: `+${stranger}` } }), 0);
  });

  it('never moves a demo number that already belongs to someone else, and does nothing when the employee is unknown', async () => {
    const n2 = demoDigits();
    await t.prisma.channelIdentity.create({ data: { organizationId: demo.orgId, memberId: demo.memberId, channel: 'WHATSAPP', externalId: `+${n2}` } });
    process.env.WHATSAPP_DEMO_NUMBER = `+${n2}`;
    process.env.WHATSAPP_DEMO_EMAIL = 'nobody-here@example.test';
    assert.equal(await post(wrap([text(n2, 'hello')])), 200);
    const still = await t.prisma.channelIdentity.findUnique({ where: { channel_externalId: { channel: 'WHATSAPP', externalId: `+${n2}` } } });
    assert.equal(still.memberId, demo.memberId);
    process.env.WHATSAPP_DEMO_NUMBER = `+${number}`;
    process.env.WHATSAPP_DEMO_EMAIL = demo.email;
  });
});
