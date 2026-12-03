// Storing a receipt file and reading it with the AI extractor. Used by the web upload and by every chat channel,
// so a receipt sent on WhatsApp is handled exactly like one uploaded in the app.
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import { audit } from './audit';
import { getExtractor } from './ai/extractor';
import { makeStorageKey, receiptReadabilityProblem, storage, verifyReceiptBuffer, type AllowedReceiptMime } from './storage';
import type { Actor } from './expenseService';

/** Checks the file by content, stores it privately and records it. Throws a 400 for a file that is not an allowed receipt. */
export async function storeReceipt(actor: Actor, buffer: Buffer) {
  const verified = verifyReceiptBuffer(buffer);
  const storageKey = makeStorageKey(actor.orgId, verified.ext);
  await storage.put(storageKey, buffer);
  return prisma.$transaction(async (tx) => {
    const r = await tx.receipt.create({
      data: {
        organizationId: actor.orgId,
        uploaderId: actor.memberId,
        storageKey,
        mimeType: verified.mimeType,
        sizeBytes: verified.sizeBytes,
        sha256: verified.sha256,
        pageCount: verified.pageCount,
        extractionStatus: 'PENDING',
      },
    });
    await audit(tx, {
      orgId: actor.orgId,
      actorId: actor.memberId,
      action: 'receipt.uploaded',
      entityType: 'Receipt',
      entityId: r.id,
      after: { mimeType: r.mimeType, sizeBytes: r.sizeBytes, sha256: r.sha256, pageCount: r.pageCount },
      ip: actor.ip,
    });
    return r;
  });
}

/**
 * Runs AI extraction on a stored receipt buffer.
 * Failure handling: timeout, API error, or invalid JSON NEVER loses the upload.
 * Marks extractionStatus = FAILED and logs the failure without receipt contents or personal data.
 */
export async function runExtractionForReceipt(
  receipt: { id: string; organizationId: string; mimeType: string; storageKey: string },
  buf: Buffer,
  filename?: string,
  actorId?: string | null,
  ip?: string | null,
) {
  const extractor = getExtractor();
  const [org, activeAccounts] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: receipt.organizationId }, select: { timezone: true } }),
    prisma.glAccount.findMany({
      where: { organizationId: receipt.organizationId, active: true },
      select: { code: true, name: true, description: true },
      orderBy: { code: 'asc' },
    }),
  ]);

  // Check the picture itself before any reading is attempted, so a blank, broken or tiny image is never sent on.
  if (extractor.readsRealImages) {
    const problem = receiptReadabilityProblem(buf, receipt.mimeType as AllowedReceiptMime);
    if (problem) return markFailed(receipt, extractor.modelName, problem, actorId, ip);
  }

  try {
    const result = await extractor.extractReceipt({
      buffer: buf,
      mimeType: receipt.mimeType as AllowedReceiptMime,
      filename,
      accounts: activeAccounts,
      timezone: org.timezone,
    });

    return await prisma.$transaction(async (tx) => {
      const row = await tx.receipt.update({
        where: { id: receipt.id },
        data: {
          extractionStatus: 'DONE',
          extractedJson: result as unknown as Prisma.InputJsonValue,
          extractionModel: extractor.modelName,
        },
      });
      await audit(tx, {
        orgId: receipt.organizationId,
        actorId: actorId ?? null,
        action: 'receipt.extracted',
        entityType: 'Receipt',
        entityId: receipt.id,
        after: { status: 'DONE', model: extractor.modelName, overallConfidence: result.overallConfidence, flags: result.flags },
        ip: ip ?? null,
      });
      return row;
    });
  } catch (err) {
    const reason = err instanceof Error ? err.name || 'ExtractionError' : 'UnknownError';
    console.warn(`[ai] extraction failed for receipt=${receipt.id} model=${extractor.modelName} reason=${reason}${err instanceof Error && reason === 'GroqApiError' ? ` (${err.message})` : ''}`);
    return markFailed(receipt, extractor.modelName, reason === 'ExtractionNotConfigured' ? 'NOT_CONFIGURED' : reason === 'ExtractionBusy' ? 'BUSY' : reason === 'PasswordException' ? 'PASSWORD_PROTECTED' : 'ERROR', actorId, ip, reason);
  }
}

/** Records that a receipt could not be read. Only a short reason code is kept, never receipt contents. */
async function markFailed(
  receipt: { id: string; organizationId: string },
  model: string,
  failure: string,
  actorId?: string | null,
  ip?: string | null,
  reason: string = failure,
) {
  return prisma.$transaction(async (tx) => {
    const row = await tx.receipt.update({
      where: { id: receipt.id },
      data: { extractionStatus: 'FAILED', extractionModel: model, extractedJson: { failure } },
    });
    await audit(tx, {
      orgId: receipt.organizationId,
      actorId: actorId ?? null,
      action: 'receipt.extraction_failed',
      entityType: 'Receipt',
      entityId: receipt.id,
      after: { status: 'FAILED', model, reason },
      ip: ip ?? null,
    });
    return row;
  });
}

/** The sentence shown to the employee when a receipt could not be read. */
export function failureMessage(failure: unknown): string {
  const code = failure && typeof failure === 'object' && 'failure' in failure ? String((failure as { failure: unknown }).failure) : '';
  if (code === 'IMAGE_TOO_SMALL') return 'This picture is too small to read. Take a clearer, closer photo of the receipt, or fill in the details by hand.';
  if (code === 'UNREADABLE_IMAGE') return 'This file could not be opened as a picture. Try another photo, or fill in the details by hand.';
  if (code === 'BUSY') return 'The receipt reader is busy right now. Wait a minute and tap Re-read, or fill in the details by hand; your receipt is still attached.';
  if (code === 'NOT_CONFIGURED') return 'Automatic reading of receipts is not switched on yet. Please fill in the details by hand; your receipt is still attached.';
  return 'Could not read this receipt automatically. Please fill in the details by hand; your receipt is still attached.';
}
