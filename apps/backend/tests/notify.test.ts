import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'crypto';
import { startApp, type Ctx, type TestUser } from './helpers';
import { notifyChat } from '../src/channels/notify';
import type { ChannelAdapter, MessageChannel } from '../src/channels/types';

// The approval notices ("waiting for you", "approved", "rejected") go to the chat accounts a person has linked.
// These tests use stand-in adapters, so nothing is ever sent to WhatsApp or Slack.
describe('approval notices in chat', () => {
  let t: Ctx;
  let emp: TestUser;
  const sent: { channel: string; to: string; text: string }[] = [];

  const target = (channel: 'WHATSAPP' | 'SLACK', ready = true, fail = false) => ({
    channel,
    ready: () => ready,
    adapter: {
      channel: channel as MessageChannel,
      fetchAttachment: async () => Buffer.alloc(0),
      send: async (to: string, text: string) => {
        if (fail) throw new Error('refused');
        sent.push({ channel, to, text });
      },
    } satisfies ChannelAdapter,
  });

  before(async () => {
    t = await startApp();
    emp = await t.register('NotifyEmp');
    await t.createOrg(emp, 'Notify Co');
    const base = { organizationId: emp.orgId!, memberId: emp.memberId! };
    const id = randomBytes(4).toString('hex');
    await t.prisma.channelIdentity.create({ data: { ...base, channel: 'WHATSAPP', externalId: `+9198${id}` } });
    await t.prisma.channelIdentity.create({ data: { ...base, channel: 'SLACK', externalId: `U${id}` } });
  });
  after(async () => {
    await t.close();
  });
  const reset = () => (sent.length = 0);

  it('tells every linked chat account, on each channel', async () => {
    reset();
    await notifyChat(emp.orgId!, emp.memberId!, 'Approved: Cafe', [target('WHATSAPP'), target('SLACK')]);
    assert.deepEqual(sent.map((s) => s.channel).sort(), ['SLACK', 'WHATSAPP']);
    assert.ok(sent.every((s) => s.text === 'Approved: Cafe'));
  });
  it('skips a channel that is not configured, silently', async () => {
    reset();
    await notifyChat(emp.orgId!, emp.memberId!, 'hello', [target('WHATSAPP', false), target('SLACK')]);
    assert.deepEqual(sent.map((s) => s.channel), ['SLACK']);
  });
  it('never throws when a channel refuses, and the other channel is still told', async () => {
    reset();
    await notifyChat(emp.orgId!, emp.memberId!, 'hello', [target('WHATSAPP', true, true), target('SLACK')]);
    assert.deepEqual(sent.map((s) => s.channel), ['SLACK']);
  });
  it('says nothing to a person with no linked account, or to someone in another organisation', async () => {
    reset();
    await notifyChat(emp.orgId!, 'no-such-member', 'hello', [target('WHATSAPP'), target('SLACK')]);
    await notifyChat('no-such-org', emp.memberId!, 'hello', [target('WHATSAPP'), target('SLACK')]);
    assert.equal(sent.length, 0);
  });
});
