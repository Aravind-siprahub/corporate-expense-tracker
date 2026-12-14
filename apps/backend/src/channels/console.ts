// The development simulator channel, also used for the in-app TEST chat. It behaves like a chat app: you "send" a message
// and read what the system says back.
//
// Everything this channel says is recorded in SimulatedMessage (the transcript the test chat shows) and is a SIMULATED
// message. It is never sent to WhatsApp and must never be reported as a delivered WhatsApp message. It is available only
// where simulatorEnabled() is true (ENABLE_DEV_SIMULATOR=true and not production).
//
// Messages from the in-app test chat carry the id prefix below. Only those get buttons and lists, so the older
// text-command simulator keeps answering in plain text exactly as before.
import { randomUUID } from 'crypto';
import prisma from '@repo/db';
import { storage } from '../storage';
import { registerAdapter, simulatorEnabled, type ChannelAdapter, type OutgoingMessage } from './types';

export const SIM_UI_PREFIX = 'simui-';
export const isTestChatMessage = (providerMessageId: string) => providerMessageId.startsWith(SIM_UI_PREFIX);
export const newTestChatMessageId = () => `${SIM_UI_PREFIX}${randomUUID()}`;
/** The id the test chat gives a member. It is created by the signed-in employee themself, never typed in. */
export const testChatExternalId = (memberId: string) => `sim:${memberId}`;

export const TEST_LABEL = 'TEST MESSAGE: simulated in the app, not sent through WhatsApp';

async function record(externalId: string, kind: string, payload: Record<string, unknown>): Promise<string> {
  if (!simulatorEnabled()) throw new Error('The simulator channel is disabled');
  const who = await prisma.channelIdentity.findUnique({ where: { channel_externalId: { channel: 'CONSOLE', externalId } } });
  // Nobody linked to this id (an old text-command test): nothing to show, nothing to deliver.
  if (!who) return 'sim-unlinked';
  const row = await prisma.simulatedMessage.create({
    data: { organizationId: who.organizationId, memberId: who.memberId, direction: 'OUT', kind, payload: { ...payload, simulated: true } as object },
  });
  return `sim-${row.id}`;
}

export const consoleAdapter: ChannelAdapter = {
  channel: 'CONSOLE',
  interactive: true,
  async fetchAttachment(ref) {
    const key = ref.storageKey;
    if (typeof key !== 'string') throw new Error('The simulator attachment has no storage key');
    return storage.getBuffer(key);
  },
  async send(externalId, text) {
    return record(externalId, 'text', { text });
  },
  async sendInteractive(externalId, m: Exclude<OutgoingMessage, { kind: 'text' }>) {
    return m.kind === 'buttons'
      ? record(externalId, 'buttons', { text: m.text, buttons: m.buttons })
      : record(externalId, 'list', { text: m.text, buttonLabel: m.buttonLabel, rows: m.rows });
  },
};

registerAdapter(consoleAdapter);
