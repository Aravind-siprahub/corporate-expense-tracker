// Tells a person about something that happened to their expenses (waiting for them, approved, rejected) in the chat
// accounts they have linked: WhatsApp and Slack. Email notices are sent separately by the approval code and are unchanged.
// Never throws: a failed chat message must not break the approval itself (the email still goes out).
import prisma from '@repo/db';
import { audit } from '../audit';
import { slackConfigured } from './slack';
import { whatsappConfigured } from './whatsapp';
import { mask } from './linking';
import { getAdapter, simulatorEnabled, type ChannelAdapter, type MessageChannel, type OutgoingMessage } from './types';
import './console';

export interface NotifyTarget {
  channel: Extract<MessageChannel, 'WHATSAPP' | 'SLACK' | 'CONSOLE'>;
  adapter: ChannelAdapter;
  /** True when this channel has everything it needs to send. Without it the channel is skipped silently. */
  ready: () => boolean;
}

// The adapter is looked up when a message is sent, not when this file loads, so a test can put a mocked Meta API in its place.
const TARGETS: NotifyTarget[] = [
  {
    channel: 'WHATSAPP',
    get adapter() {
      return getAdapter('WHATSAPP');
    },
    ready: () => whatsappConfigured() && Boolean(process.env.WHATSAPP_ACCESS_TOKEN?.trim()),
  },
  {
    channel: 'SLACK',
    get adapter() {
      return getAdapter('SLACK');
    },
    ready: () => slackConfigured() && Boolean(process.env.SLACK_BOT_TOKEN?.trim()),
  },
  // The in-app TEST chat (development and authorised demos only). Messages go to the on-screen transcript, never to WhatsApp.
  {
    channel: 'CONSOLE',
    get adapter() {
      return getAdapter('CONSOLE');
    },
    ready: () => simulatorEnabled(),
  },
];

/** WhatsApp only allows a free-form message within this long after the person last messaged us. */
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Is WhatsApp's customer-service window open for this phone? It opens when the person messages us and stays open for 24
 * hours. Linking counts as a message from them (they sent the code from that phone), so a newly linked employee is in
 * the window even before they send anything else. Each phone has its own window: an employee's and their manager's are
 * independent.
 */
export async function whatsappWindowOpen(orgId: string, memberId: string, externalId: string, linkedAt: Date, now: number = Date.now()): Promise<boolean> {
  const last = await prisma.inboundMessage.findFirst({
    where: { organizationId: orgId, memberId, channel: 'WHATSAPP', externalId },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  const lastMs = Math.max(last?.createdAt.getTime() ?? 0, linkedAt.getTime());
  return now - lastMs <= WHATSAPP_WINDOW_MS;
}

const record = async (orgId: string, expenseId: string, action: string, after: Record<string, unknown>) => {
  try {
    await audit(prisma, { orgId, actorId: null, action, entityType: 'Expense', entityId: expenseId, after });
  } catch (e) {
    console.warn('[notify] could not record the notification outcome:', e instanceof Error ? e.message : 'error');
  }
};

/**
 * Tells an employee about their expense in the chat accounts they linked, and records on THE EXPENSE what happened:
 *   expense.notified               the provider accepted it. This is NOT a delivered message: delivery is reported later,
 *                                  and a failure report adds expense.notification_failed.
 *   expense.notification_not_sent  the send was refused or paused (for example while Meta reports the account locked).
 *   expense.notification_unavailable  WhatsApp's 24-hour window is closed and there is no approved template to use, so
 *                                  no message was attempted. The email notice (sent separately) is the fallback.
 * Never throws: a failed chat notice must not break an approval.
 */
export async function notifyExpense(
  orgId: string,
  memberId: string,
  expenseId: string,
  message: OutgoingMessage,
  targets: NotifyTarget[] = TARGETS,
  now: number = Date.now(),
): Promise<void> {
  for (const t of targets) {
    if (!t.ready()) continue;
    try {
      const ids = await prisma.channelIdentity.findMany({ where: { organizationId: orgId, memberId, channel: t.channel } });
      for (const id of ids) {
        const masked = mask(id.externalId);
        if (t.channel === 'WHATSAPP') {
          if (!(await whatsappWindowOpen(orgId, memberId, id.externalId, id.createdAt, now))) {
            await record(orgId, expenseId, 'expense.notification_unavailable', {
              channel: t.channel,
              masked,
              reason: 'More than 24 hours since the employee last messaged on WhatsApp, and no approved message template is configured, so no message was attempted.',
            });
            continue;
          }
        }
        try {
          const providerMessageId =
            message.kind !== 'text' && t.adapter.interactive && t.adapter.sendInteractive
              ? await t.adapter.sendInteractive(id.externalId, message)
              : await t.adapter.send(id.externalId, message.kind === 'text' ? message.text : message.fallbackText);
          const simulated = t.channel === 'CONSOLE';
          await record(orgId, expenseId, 'expense.notified', {
            channel: t.channel,
            masked,
            outcome: simulated ? 'simulated_test_message' : 'accepted_by_provider',
            note: simulated
              ? 'Simulated test message shown in the app test chat. It was NOT sent through WhatsApp.'
              : 'Accepted by the provider. Delivery is not confirmed unless the provider reports it.',
            providerMessageId: providerMessageId ?? null,
          });
        } catch (e) {
          await record(orgId, expenseId, 'expense.notification_not_sent', { channel: t.channel, masked, reason: (e instanceof Error ? e.message : 'send failed').slice(0, 200) });
          console.warn(`[notify] ${t.channel} message not sent: ${e instanceof Error ? e.message : 'error'}`);
        }
      }
    } catch (e) {
      console.warn(`[notify] could not look up linked ${t.channel} accounts: ${e instanceof Error ? e.message : 'error'}`);
    }
  }
}

export async function notifyChat(orgId: string, memberId: string, text: string, targets: NotifyTarget[] = TARGETS, now: number = Date.now()): Promise<void> {
  for (const t of targets) {
    if (!t.ready()) continue;
    try {
      const ids = await prisma.channelIdentity.findMany({ where: { organizationId: orgId, memberId, channel: t.channel } });
      for (const id of ids) {
        // Same rule as notifyExpense: no free-form WhatsApp message once the 24-hour window is closed (the email still goes out).
        if (t.channel === 'WHATSAPP' && !(await whatsappWindowOpen(orgId, memberId, id.externalId, id.createdAt, now))) {
          console.warn('[notify] WhatsApp message not attempted: more than 24 hours since this person last messaged, and no approved template is configured');
          continue;
        }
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
