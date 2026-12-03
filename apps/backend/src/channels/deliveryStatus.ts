// Records, accurately, that a message we tried to send was NOT delivered. Two ways it can happen:
//  - the send call itself is refused (reason is Meta's code in the error text), or
//  - Meta accepts it and later reports "failed" in a status webhook (for example 131031, Business Account locked).
// The stored reply text on a chat message is what we TRIED to say, not proof it arrived. These audit entries are the
// proof it did not. Recording never throws: a failed notice must not break the expense workflow.
import prisma from '@repo/db';
import { audit } from '../audit';
import { mask } from './linking';
import { tripSendBreaker } from './sendBreaker';
import type { FailedDelivery } from './whatsapp';

export async function recordReplyNotSent(orgId: string, memberId: string | null, messageId: string, channel: string, reason: string): Promise<void> {
  try {
    await audit(prisma, {
      orgId,
      actorId: null,
      action: 'channel.reply_not_sent',
      entityType: 'InboundMessage',
      entityId: messageId,
      after: { channel, reason: reason.slice(0, 200), memberId },
    });
  } catch (e) {
    console.warn('[channels] could not record an unsent reply:', e instanceof Error ? e.message : 'error');
  }
}

export async function recordFailedDeliveries(failures: FailedDelivery[]): Promise<void> {
  for (const f of failures) {
    try {
      const identity = await prisma.channelIdentity.findFirst({ where: { channel: 'WHATSAPP', externalId: f.recipient } });
      console.warn(`[whatsapp] delivery failed (code ${f.code ?? 'unknown'}) to ${mask(f.recipient)}`);
      // A lock report means more sends cannot succeed for now: pause them (see sendBreaker.ts).
      tripSendBreaker(f.code);
      if (!identity) continue; // not one of our employees: nothing of theirs to record
      await audit(prisma, {
        orgId: identity.organizationId,
        actorId: null,
        action: 'channel.delivery_failed',
        entityType: 'ChannelIdentity',
        entityId: identity.id,
        after: { channel: 'WHATSAPP', masked: mask(f.recipient), code: f.code, title: f.title, providerMessageId: f.messageId },
      });
      // If that message was about an expense, say so on the expense too, so the app can show "not delivered".
      const about = await prisma.auditLog.findFirst({
        where: { organizationId: identity.organizationId, action: 'expense.notified', after: { path: ['providerMessageId'], equals: f.messageId } },
        select: { entityId: true },
      });
      if (about) {
        await audit(prisma, {
          orgId: identity.organizationId,
          actorId: null,
          action: 'expense.notification_failed',
          entityType: 'Expense',
          entityId: about.entityId,
          after: { channel: 'WHATSAPP', masked: mask(f.recipient), code: f.code, title: f.title, providerMessageId: f.messageId },
        });
      }
    } catch (e) {
      console.warn('[whatsapp] could not record a failed delivery:', e instanceof Error ? e.message : 'error');
    }
  }
}
