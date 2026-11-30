import { Router } from 'express';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import prisma from '@repo/db';
import { HttpError, parse, wrap } from '../lib';
import { ingestMessage } from '../channels/ingest';
import { simulatorEnabled } from '../channels/types';
import { makeStorageKey, storage } from '../storage';
import { runNow } from '../pipeline/worker';

export const dev = Router();

const Body = z
  .object({
    externalId: z.string().trim().min(3).max(64),
    text: z.string().max(4000).optional(),
    /** A file, base64 encoded (a receipt photo or PDF). */
    fileBase64: z.string().max(14_000_000).optional(),
    filename: z.string().max(120).optional(),
    /** Send the same id twice to test that a repeated delivery is ignored. */
    messageId: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

// Development simulator: "sends" a chat message as if it came from a phone, runs it through the real pipeline and
// returns what the system answered. It does not exist unless ENABLE_DEV_SIMULATOR=true and NODE_ENV is not production.
dev.post(
  '/dev/simulate',
  wrap(async (req, res) => {
    if (!simulatorEnabled()) throw new HttpError(404, 'Not found');
    const b = parse<{ externalId: string; text?: string; fileBase64?: string; filename?: string; messageId?: string }>(Body, req.body);

    let attachment: { filename?: string; ref: Record<string, unknown> } | undefined;
    if (b.fileBase64) {
      const key = makeStorageKey('simulator', 'bin');
      await storage.put(key, Buffer.from(b.fileBase64, 'base64'));
      attachment = { filename: b.filename, ref: { storageKey: key } };
    }
    const result = await ingestMessage({
      channel: 'CONSOLE',
      externalId: b.externalId,
      providerMessageId: b.messageId ?? randomUUID(),
      text: b.text ?? null,
      attachment,
    });
    if (result.id) await runNow(result.id);
    const row = result.id ? await prisma.inboundMessage.findUnique({ where: { id: result.id } }) : null;
    res.json({
      duplicate: result.duplicate,
      status: row?.status ?? null,
      replies: (row?.replies as string[] | null) ?? (result.immediateReply ? [result.immediateReply] : []),
    });
  }),
);
