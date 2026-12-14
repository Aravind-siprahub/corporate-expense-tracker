// Where every channel's messages enter. A webhook verifies the provider's signature, turns the request into a
// NormalizedMessage and calls ingestMessage. It answers the provider straight away; the work happens later in the worker.
//
//  - The same provider message id is stored once (providers retry), so a repeated delivery changes nothing.
//  - A sender we do not recognise is answered once with a generic reply and nothing else is kept: no text, no file,
//    only a hash and the last 4 characters of their id. The one exception is a link code, which makes them known.
import { createHash } from 'crypto';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import { getAdapter, simulatorEnabled, type MessageChannel, type NormalizedMessage } from './types';
import { mask, tryLinkFromMessage } from './linking';
import { ensureDemoIdentity } from './demoAuth';
import './console';
import './slack';
import './whatsapp';
import './email';

export const UNKNOWN_SENDER_REPLY =
  "Sorry, this number isn't linked to an expense account yet. Open the Expense Tracker app, go to Settings, and follow the steps to link it.";
export const LINKED_REPLY = 'Linked. You can now send a photo of a receipt, or describe an expense in a message. Send "help" for the options.';
export const LINK_TAKEN_REPLY = 'That account is already linked to a different person, so it cannot be linked again.';

const MAX_TEXT = 4000;
const hashId = (channel: MessageChannel, externalId: string) => createHash('sha256').update(`${channel}:${externalId}`).digest('hex');

export interface IngestResult {
  /** The stored message id; null when the sender was unknown and was answered on the spot. */
  id: string | null;
  duplicate: boolean;
  /** The reply already sent (unknown senders and link codes only). Normal messages are answered by the worker. */
  immediateReply?: string;
}

export async function ingestMessage(msg: NormalizedMessage): Promise<IngestResult> {
  if (msg.channel === 'CONSOLE' && !simulatorEnabled()) throw new Error('The simulator channel is disabled');
  const externalId = msg.externalId.trim();
  const text = msg.text ? msg.text.slice(0, MAX_TEXT) : null;
  const hash = hashId(msg.channel, externalId);

  let identity = await prisma.channelIdentity.findUnique({ where: { channel_externalId: { channel: msg.channel, externalId } } });
  // The backend-configured demo number (POC only) is the one number that needs no linking step; anyone else is still a stranger.
  if (!identity && msg.channel === 'WHATSAPP' && (await ensureDemoIdentity(externalId))) {
    identity = await prisma.channelIdentity.findUnique({ where: { channel_externalId: { channel: msg.channel, externalId } } });
  }
  // The message's own time (WhatsApp's 24-hour window runs from it), never later than now.
  const at = msg.sentAt && msg.sentAt.getTime() <= Date.now() ? msg.sentAt : new Date();

  const base = {
    channel: msg.channel,
    providerMessageId: msg.providerMessageId,
    externalIdHash: hash,
    externalIdMasked: mask(externalId),
    createdAt: at,
  };

  // ── A person we know: queue it. The worker does the rest. ──
  if (identity) {
    try {
      const row = await prisma.inboundMessage.create({
        data: {
          ...base,
          externalId,
          organizationId: identity.organizationId,
          memberId: identity.memberId,
          text,
          // A file, or (for a tap on a button or list row) the id of that button. Only a linked employee's tap is kept.
          attachmentRef: (msg.attachment ?? (msg.reply ? { reply: msg.reply } : undefined)) as unknown as Prisma.InputJsonValue | undefined,
        },
      });
      return { id: row.id, duplicate: false };
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') return { id: null, duplicate: true };
      throw e;
    }
  }

  // ── A stranger. Record that something arrived (for the duplicate check), but keep no content. ──
  let row;
  try {
    row = await prisma.inboundMessage.create({ data: { ...base, status: 'IGNORED', processedAt: new Date() } });
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') return { id: null, duplicate: true };
    throw e;
  }

  // Someone sending too many unrecognised messages gets no more answers (this also slows down guessing link codes).
  const since = new Date(Date.now() - 15 * 60 * 1000);
  const recent = await prisma.inboundMessage.count({ where: { channel: msg.channel, externalIdHash: hash, createdAt: { gt: since } } });
  if (recent > 10) return { id: row.id, duplicate: false };

  let reply: string | null = null;
  if (text) {
    const linked = await tryLinkFromMessage(msg.channel, externalId, text, at);
    if (linked.kind === 'LINKED') reply = LINKED_REPLY;
    else if (linked.kind === 'TAKEN') reply = LINK_TAKEN_REPLY;
  }
  if (!reply) {
    // One generic answer per sender per day, so a stranger cannot make us message them repeatedly.
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const answered = await prisma.inboundMessage.count({
      where: { channel: msg.channel, externalIdHash: hash, createdAt: { gt: dayAgo }, replies: { array_contains: [UNKNOWN_SENDER_REPLY] }, id: { not: row.id } },
    });
    if (answered === 0) reply = UNKNOWN_SENDER_REPLY;
  }
  if (reply) {
    await prisma.inboundMessage.update({ where: { id: row.id }, data: { replies: [reply] } });
    try {
      await getAdapter(msg.channel).send(externalId, reply);
    } catch {
      console.warn(`[channels] could not send a reply on ${msg.channel}`);
    }
  }
  return { id: row.id, duplicate: false, immediateReply: reply ?? undefined };
}
