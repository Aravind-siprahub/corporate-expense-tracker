// Linking a chat identity (a phone number, a Slack user) to an employee.
//
// The employee generates a one-time code in the app and then SENDS it from the phone or Slack account they want to link.
// Sending it from there proves they hold that account, and needs no outbound message (so no message template). Only a
// hash of the code is stored, it expires after 15 minutes and works once. An identity can belong to one person only.
import prisma from '@repo/db';
import { audit } from '../audit';
import { formatCode, hashCode, makeCode, normalizeCode } from '../codes';
import type { MessageChannel } from './types';

const CODE_MINUTES = 15;

/** A code to send from the account being linked. The plain code is returned once and cannot be read back. */
export async function createLinkCode(a: { orgId: string; memberId: string; channel: MessageChannel }) {
  const code = makeCode();
  const expiresAt = new Date(Date.now() + CODE_MINUTES * 60 * 1000);
  await prisma.$transaction([
    // A new code replaces any earlier unused one, so only one code is ever valid.
    prisma.channelLinkCode.deleteMany({ where: { memberId: a.memberId, channel: a.channel, usedAt: null } }),
    prisma.channelLinkCode.create({
      data: { organizationId: a.orgId, memberId: a.memberId, channel: a.channel, codeHash: hashCode(code), expiresAt },
    }),
  ]);
  return { code: formatCode(code), expiresAt };
}

export type LinkResult =
  | { kind: 'LINKED'; orgId: string; memberId: string }
  | { kind: 'TAKEN' } // this identity already belongs to someone else
  | { kind: 'NO_MATCH' };

/**
 * Codes a message could hold. A message that is only a code ("ABCD-2345") is one candidate. The "Open WhatsApp" button
 * types a sentence that ends in the code ("Link my Expense Tracker account: ABCD-2345"), so code-shaped words inside a
 * longer message are candidates too. A candidate only counts if it matches a live, unused code, so extra candidates
 * cannot link anything on their own. At most 3 are tried, which keeps guessing no cheaper than before.
 */
export function codeCandidates(text: string): string[] {
  const out: string[] = [];
  const whole = normalizeCode(text);
  if (/^[A-Z2-9]{8}$/.test(whole)) out.push(whole);
  const upper = text.toUpperCase();
  for (const m of upper.matchAll(/(?<![A-Z0-9])([A-HJ-NP-Z2-9]{4})[\s-]?([A-HJ-NP-Z2-9]{4})(?![A-Z0-9])/g)) {
    const c = m[1] + m[2];
    if (!out.includes(c)) out.push(c);
    if (out.length >= 3) break;
  }
  return out.slice(0, 3);
}

/** Does a message from `externalId` that holds a code complete a link? Anything that is not a valid live code is NO_MATCH. */
export async function tryLinkFromMessage(channel: MessageChannel, externalId: string, text: string, at: Date = new Date()): Promise<LinkResult> {
  let row = null;
  for (const code of codeCandidates(text)) {
    row = await prisma.channelLinkCode.findFirst({
      where: { codeHash: hashCode(code), channel, usedAt: null, expiresAt: { gt: new Date() } },
    });
    if (row) break;
  }
  if (!row) return { kind: 'NO_MATCH' };

  const taken = await prisma.channelIdentity.findUnique({ where: { channel_externalId: { channel, externalId } } });
  if (taken) return taken.memberId === row.memberId ? { kind: 'LINKED', orgId: row.organizationId, memberId: row.memberId } : { kind: 'TAKEN' };

  const member = await prisma.orgMember.findFirst({ where: { id: row.memberId, organizationId: row.organizationId, active: true } });
  if (!member) return { kind: 'NO_MATCH' };

  try {
    await prisma.$transaction(async (tx) => {
      // The code is spent first, so two people racing with one code cannot both use it.
      const used = await tx.channelLinkCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
      if (!used.count) throw new Error('code already used');
      // createdAt is the time of the message that proved they hold this phone: it counts as their last message to us.
      await tx.channelIdentity.create({ data: { organizationId: row.organizationId, memberId: row.memberId, channel, externalId, createdAt: at } });
      await audit(tx, {
        orgId: row.organizationId,
        actorId: row.memberId,
        action: 'channel.linked',
        entityType: 'ChannelIdentity',
        entityId: row.memberId,
        after: { channel, masked: mask(externalId) },
      });
    });
  } catch {
    return { kind: 'NO_MATCH' };
  }
  return { kind: 'LINKED', orgId: row.organizationId, memberId: row.memberId };
}

/** +919876543210 to ••••3210, so a person can recognise their number without the full value sitting in logs and lists. */
export const mask = (externalId: string) => (externalId.length <= 4 ? '••••' : `••••${externalId.slice(-4)}`);
