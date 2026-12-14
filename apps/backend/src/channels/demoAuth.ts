// Backend-authorised demo numbers for the internal proof of concept (dummy data only).
//
// WHATSAPP_DEMO_NUMBER and WHATSAPP_DEMO_EMAIL (both in the server .env, never in an app) name ONE WhatsApp number and the
// employee it belongs to. A message from exactly that number is treated as that employee without the one-time code step.
// Everything else is unchanged: any other number is still a stranger, the one-time-code linking in linking.ts is intact for
// every other employee and for future production use, and nothing here widens what a linked employee can do.
//
// Safety rules:
//  - Both values must be set. With either empty this module does nothing.
//  - The number is compared after normalising to +digits, as a whole. No prefixes, no patterns, no lists.
//  - The employee must exist, be active, and be the only active member with that email (otherwise nothing is linked).
//  - A number already linked to a different employee is never moved.
//  - It is switched off when NODE_ENV is production unless WHATSAPP_DEMO_ALLOW_PRODUCTION=true is set on purpose.
import prisma from '@repo/db';
import { audit } from '../audit';
import { mask } from './linking';

const digits = (s: string) => s.replace(/\D/g, '');

export function demoConfig(env: NodeJS.ProcessEnv = process.env): { number: string; email: string } | null {
  const d = digits(env.WHATSAPP_DEMO_NUMBER ?? '');
  const email = (env.WHATSAPP_DEMO_EMAIL ?? '').trim().toLowerCase();
  if (d.length < 8 || !email) return null;
  if (env.NODE_ENV === 'production' && env.WHATSAPP_DEMO_ALLOW_PRODUCTION !== 'true') return null;
  return { number: `+${d}`, email };
}

/** Find the demo employee's active membership, or null when it is missing or ambiguous. */
async function demoMember(email: string) {
  const members = await prisma.orgMember.findMany({ where: { active: true, user: { email } }, select: { id: true, organizationId: true } });
  return members.length === 1 ? members[0] : null;
}

/**
 * Make sure the demo number is linked to the demo employee, when `externalId` is that number.
 * Returns true when the number is (now) linked to the demo employee. Safe to call on every message.
 */
export async function ensureDemoIdentity(externalId: string): Promise<boolean> {
  const cfg = demoConfig();
  if (!cfg || externalId.trim() !== cfg.number) return false;
  const member = await demoMember(cfg.email);
  if (!member) return false;
  const existing = await prisma.channelIdentity.findUnique({ where: { channel_externalId: { channel: 'WHATSAPP', externalId: cfg.number } } });
  if (existing) return existing.memberId === member.id;
  try {
    await prisma.$transaction(async (tx) => {
      await tx.channelIdentity.create({ data: { organizationId: member.organizationId, memberId: member.id, channel: 'WHATSAPP', externalId: cfg.number } });
      await audit(tx, {
        orgId: member.organizationId,
        actorId: member.id,
        action: 'channel.demo_authorised',
        entityType: 'ChannelIdentity',
        entityId: member.id,
        after: { channel: 'WHATSAPP', masked: mask(cfg.number), source: 'backend-config' },
      });
    });
  } catch {
    return false; // a concurrent message created it first, or the number changed hands
  }
  return true;
}

/** Is this stored identity the backend-managed demo one? The app hides Disconnect for it and the API refuses to remove it. */
export function isDemoIdentity(externalId: string): boolean {
  const cfg = demoConfig();
  return Boolean(cfg && externalId === cfg.number);
}

/** For the app's WhatsApp card: link the demo employee's number up front so it shows as connected before any message. */
export async function ensureDemoIdentityForMember(memberId: string): Promise<void> {
  const cfg = demoConfig();
  if (!cfg) return;
  const m = await prisma.orgMember.findFirst({ where: { id: memberId, active: true, user: { email: cfg.email } }, select: { id: true } });
  if (m) await ensureDemoIdentity(cfg.number);
}
