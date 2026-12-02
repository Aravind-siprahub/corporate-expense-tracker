// Tells a person about something that happened to their expenses (waiting for them, approved, rejected) in the chat
// accounts they have linked: WhatsApp and Slack. Email notices are sent separately by the approval code and are unchanged.
// Never throws: a failed chat message must not break the approval itself (the email still goes out).
import prisma from '@repo/db';
import { slackAdapter, slackConfigured } from './slack';
import { whatsappAdapter, whatsappConfigured } from './whatsapp';
import type { ChannelAdapter, MessageChannel } from './types';

interface NotifyTarget {
  channel: Extract<MessageChannel, 'WHATSAPP' | 'SLACK'>;
  adapter: ChannelAdapter;
  /** True when this channel has everything it needs to send. Without it the channel is skipped silently. */
  ready: () => boolean;
}

const TARGETS: NotifyTarget[] = [
  { channel: 'WHATSAPP', adapter: whatsappAdapter, ready: () => whatsappConfigured() && Boolean(process.env.WHATSAPP_ACCESS_TOKEN?.trim()) },
  { channel: 'SLACK', adapter: slackAdapter, ready: () => slackConfigured() && Boolean(process.env.SLACK_BOT_TOKEN?.trim()) },
];

export async function notifyChat(orgId: string, memberId: string, text: string, targets: NotifyTarget[] = TARGETS): Promise<void> {
  for (const t of targets) {
    if (!t.ready()) continue;
    try {
      const ids = await prisma.channelIdentity.findMany({ where: { organizationId: orgId, memberId, channel: t.channel } });
      for (const id of ids) {
        try {
          await t.adapter.send(id.externalId, text);
        } catch (e) {
          // WhatsApp refuses a free-form message outside its 24-hour window; the email is the fallback.
          console.warn(`[notify] ${t.channel} message not delivered: ${e instanceof Error ? e.message : 'error'}`);
        }
      }
    } catch (e) {
      console.warn(`[notify] could not look up linked ${t.channel} accounts: ${e instanceof Error ? e.message : 'error'}`);
    }
  }
}
