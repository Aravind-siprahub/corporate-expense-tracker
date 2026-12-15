import { Router } from 'express';
import prisma from '@repo/db';
import { z } from 'zod';
import { HttpError, parse, requireOrg, wrap } from '../../lib';
import { audit, clientIp } from '../../audit';
import { createLinkCode } from '../../channels/linking';
import { mask } from '../../channels/linking';
import { ensureDemoIdentityForMember, isDemoIdentity } from '../../channels/demoAuth';
import { simulatorEnabled } from '../../channels/types';
import { linkMessage, whatsappBusinessNumber, whatsappLinkUrl } from '../../channels/whatsappNumber';
import { emailConfigured } from '../../channels/email';
import { slackConfigured } from '../../channels/slack';
import { whatsappConfigured } from '../../channels/whatsapp';

export const channels = Router();

const LinkSchema = z.object({ channel: z.enum(['WHATSAPP', 'SLACK', 'EMAIL', 'CONSOLE']) }).strict();

// The messaging accounts linked to me. Only the last 4 characters of an id are ever shown.
channels.get(
  '/corp/channels',
  requireOrg,
  wrap(async (req, res) => {
    await ensureDemoIdentityForMember(req.ctx.memberId!);
    const rows = await prisma.channelIdentity.findMany({
      where: { organizationId: req.ctx.orgId, memberId: req.ctx.memberId },
      orderBy: { createdAt: 'asc' },
    });
    const accounts = rows.map((r) => ({ id: r.id, channel: r.channel, account: mask(r.externalId), verifiedAt: r.verifiedAt, managed: isDemoIdentity(r.externalId) }));
    if (req.query.includeAvailability === 'true') {
      res.json({
        accounts,
        available: {
          WHATSAPP: whatsappConfigured() && Boolean(process.env.WHATSAPP_ACCESS_TOKEN?.trim() && process.env.WHATSAPP_PHONE_NUMBER_ID?.trim()),
          SLACK: slackConfigured() && Boolean(process.env.SLACK_BOT_TOKEN?.trim()),
          EMAIL: emailConfigured(),
        },
      });
      return;
    }
    res.json(accounts);
  }),
);

// Step 1 of linking: get a one-time code, then send it from the phone or Slack account to link. Shown once.
channels.post(
  '/corp/channels/link-code',
  requireOrg,
  wrap(async (req, res) => {
    const { channel } = parse<{ channel: 'WHATSAPP' | 'SLACK' | 'EMAIL' | 'CONSOLE' }>(LinkSchema, req.body);
    if (channel === 'CONSOLE' && !simulatorEnabled()) throw new HttpError(400, 'That channel is not available');
    const { code, expiresAt } = await createLinkCode({ orgId: req.ctx.orgId!, memberId: req.ctx.memberId!, channel });
    // For WhatsApp the app also gets the company number and a link that opens WhatsApp with the message typed.
    // Both are public; the Meta credentials never leave the server. `url` is null when the number is not known,
    // and the app then tells the employee to send the code to the company WhatsApp number.
    let whatsapp: { number: string | null; url: string | null; message: string } | undefined;
    if (channel === 'WHATSAPP') {
      const message = linkMessage(code);
      const digits = await whatsappBusinessNumber();
      whatsapp = { number: digits ? `+${digits}` : null, url: digits ? whatsappLinkUrl(digits, message) : null, message };
    }
    res.status(201).json({ code, expiresAt, ...(whatsapp ? { whatsapp } : {}) });
  }),
);

// Unlink one of my accounts. It stops working at once and can be linked to someone else afterwards.
channels.delete(
  '/corp/channels/:id',
  requireOrg,
  wrap(async (req, res) => {
    const orgId = req.ctx.orgId!;
    await prisma.$transaction(async (tx) => {
      const row = await tx.channelIdentity.findFirst({ where: { id: req.params.id, organizationId: orgId, memberId: req.ctx.memberId! } });
      if (!row) throw new HttpError(404, 'Linked account not found');
      if (isDemoIdentity(row.externalId)) throw new HttpError(409, 'This number is set up by your administrator and cannot be disconnected here');
      await tx.channelIdentity.delete({ where: { id: row.id } });
      await tx.conversationState.deleteMany({ where: { memberId: row.memberId, channel: row.channel } });
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'channel.unlinked',
        entityType: 'ChannelIdentity',
        entityId: row.id,
        before: { channel: row.channel, masked: mask(row.externalId) },
        ip: clientIp(req),
      });
    });
    res.status(204).end();
  }),
);
