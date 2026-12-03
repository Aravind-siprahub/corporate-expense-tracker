// The in-app TEST chat: a WhatsApp-style conversation for development and authorised demos, run by the signed-in person
// as themself. It feeds the SAME pipeline as WhatsApp (ingest, queue, processMessage, expense services, policies,
// approvals); only the last step differs, because what the system says is written to an on-screen transcript instead of
// being sent to Meta. Every message in it is a SIMULATED test message and is labelled as one.
//
// It exists only where ENABLE_DEV_SIMULATOR=true and NODE_ENV is not production (anywhere else it answers 404). No
// credentials are involved: the person is identified by their normal login, and the test chat id is made for them.
import { Router } from 'express';
import { z } from 'zod';
import prisma from '@repo/db';
import { HttpError, parse, requireOrg, wrap } from '../../lib';
import { ingestMessage } from '../../channels/ingest';
import { newTestChatMessageId, TEST_LABEL, testChatExternalId } from '../../channels/console';
import { simulatorEnabled } from '../../channels/types';
import { makeStorageKey, storage } from '../../storage';
import { runNow } from '../../pipeline/worker';

export const simulator = Router();

const MAX_FILE_BYTES = 10 * 1024 * 1024;

const SendSchema = z
  .object({
    text: z.string().max(4000).optional(),
    /** A receipt photo or PDF, base64 encoded. */
    fileBase64: z.string().max(14_000_000).optional(),
    filename: z.string().max(120).optional(),
    mimeType: z.string().max(100).optional(),
    /** A tap on a button or a list row from an earlier test message. */
    reply: z.object({ id: z.string().min(1).max(220), title: z.string().max(120).optional() }).strict().optional(),
  })
  .strict();

function requireSimulator() {
  if (!simulatorEnabled()) throw new HttpError(404, 'Not found');
}

/** The signed-in person's own test chat id. Created on first use; one per person, never typed in. */
async function ensureIdentity(orgId: string, memberId: string) {
  const externalId = testChatExternalId(memberId);
  await prisma.channelIdentity.upsert({
    where: { channel_externalId: { channel: 'CONSOLE', externalId } },
    update: {},
    create: { organizationId: orgId, memberId, channel: 'CONSOLE', externalId },
  });
  return externalId;
}

const transcript = async (memberId: string) => {
  const rows = await prisma.simulatedMessage.findMany({ where: { memberId }, orderBy: { createdAt: 'asc' }, take: 200 });
  return rows.map((r) => ({ id: r.id, direction: r.direction, kind: r.kind, createdAt: r.createdAt, ...(r.payload as object), simulated: true }));
};

simulator.get(
  '/corp/simulator/status',
  requireOrg,
  wrap(async (_req, res) => {
    res.json({ enabled: simulatorEnabled(), label: TEST_LABEL });
  }),
);

// Everything said in my test chat so far (mine only). Opening it also links this person's test chat id, so notices
// (for example a manager's "approved" or "needs clarification") can reach it.
simulator.get(
  '/corp/simulator/messages',
  requireOrg,
  wrap(async (req, res) => {
    requireSimulator();
    await ensureIdentity(req.ctx.orgId!, req.ctx.memberId!);
    res.json({ label: TEST_LABEL, messages: await transcript(req.ctx.memberId!) });
  }),
);

simulator.post(
  '/corp/simulator/send',
  requireOrg,
  wrap(async (req, res) => {
    requireSimulator();
    const b = parse<z.infer<typeof SendSchema>>(SendSchema, req.body);
    if (!b.text && !b.fileBase64 && !b.reply) throw new HttpError(400, 'Send some text, a file or a button tap');
    const orgId = req.ctx.orgId!;
    const memberId = req.ctx.memberId!;
    const externalId = await ensureIdentity(orgId, memberId);

    let attachment: { mimeType?: string; filename?: string; ref: Record<string, unknown> } | undefined;
    if (b.fileBase64) {
      const bytes = Buffer.from(b.fileBase64, 'base64');
      if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw new HttpError(400, 'The file is empty or larger than 10 MB');
      const key = makeStorageKey('simulator', 'bin');
      await storage.put(key, bytes);
      attachment = { mimeType: b.mimeType, filename: b.filename, ref: { storageKey: key } };
    }

    // What the person "sent", as it appears in their chat.
    await prisma.simulatedMessage.create({
      data: {
        organizationId: orgId,
        memberId,
        direction: 'IN',
        kind: attachment ? 'file' : 'text',
        payload: { text: b.text ?? b.reply?.title ?? null, filename: b.filename ?? null, tapped: b.reply ? true : undefined, simulated: true } as object,
      },
    });

    const result = await ingestMessage({
      channel: 'CONSOLE',
      externalId,
      providerMessageId: newTestChatMessageId(),
      text: b.text ?? null,
      attachment,
      reply: b.reply ? { id: b.reply.id, title: b.reply.title ?? null } : null,
    });
    if (result.id) await runNow(result.id);
    res.json({ label: TEST_LABEL, messages: await transcript(memberId) });
  }),
);

// Start the test chat again: clears my transcript and any half-finished conversation (expenses already created stay).
simulator.post(
  '/corp/simulator/reset',
  requireOrg,
  wrap(async (req, res) => {
    requireSimulator();
    await prisma.simulatedMessage.deleteMany({ where: { memberId: req.ctx.memberId! } });
    await prisma.conversationState.deleteMany({ where: { memberId: req.ctx.memberId!, channel: 'CONSOLE' } });
    res.json({ label: TEST_LABEL, messages: [] });
  }),
);
