import { Router, type Request, type RequestHandler } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import { ReceiptExtractionResultSchema, type ReceiptExtractionResult } from '@repo/validators';
import { HttpError, requireOrg, wrap } from '../../lib';
import { audit, clientIp } from '../../audit';
import { visibleMemberIds } from '../../rbac';
import {
  makeStorageKey,
  RECEIPT_MAX_BYTES,
  storage,
  verifyReceiptBuffer,
  type AllowedReceiptMime,
} from '../../storage';
import { getExtractor } from '../../ai/extractor';

export const receipts = Router();

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  keyGenerator: (req) => req.ctx?.memberId ?? 'anon',
  validate: { keyGeneratorIpFallback: false },
  message: { message: 'Too many receipt uploads. Please wait a few minutes and try again.' },
});

const extractLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  keyGenerator: (req) => req.ctx?.memberId ?? 'anon',
  validate: { keyGeneratorIpFallback: false },
  message: { message: 'Too many extraction requests. Please wait a few minutes and try again.' },
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: RECEIPT_MAX_BYTES, files: 1 },
});

const singleFileMiddleware: RequestHandler = (req, res, next) => {
  // @types/multer bundles its own copy of the Express types, so the request type needs a bridge.
  const mreq = req as unknown as Parameters<ReturnType<typeof upload.single>>[0];
  const mres = res as unknown as Parameters<ReturnType<typeof upload.single>>[1];
  upload.single('file')(mreq, mres, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return next(new HttpError(400, 'Receipt files must be 10 MB or smaller'));
      }
      return next(new HttpError(400, err.message));
    }
    return next(err);
  });
};

/**
 * Loads a receipt in the caller's organisation if the caller is allowed to see it:
 *  - If linked to an expense: the same visibility rule as the expense (owner, manager of direct report, assigned approver, or finance admin).
 *  - If not yet linked to an expense: the uploader themselves, their manager, or a finance admin.
 * Returns 404 for unknown IDs, other organisations, or receipts the caller may not see.
 */
export async function loadVisibleReceipt(req: Request, id: string) {
  const orgId = req.ctx.orgId!;
  const r = await prisma.receipt.findFirst({
    where: { id, organizationId: orgId },
    include: { expense: { select: { id: true, submitterId: true, approverId: true } } },
  });
  if (!r) throw new HttpError(404, 'Receipt not found');

  const ids = await visibleMemberIds(req.ctx);
  if (ids !== null) {
    const canSeeUploader = ids.includes(r.uploaderId);
    const canSeeExpense =
      r.expense != null && (ids.includes(r.expense.submitterId) || r.expense.approverId === req.ctx.memberId);
    if (!canSeeUploader && !canSeeExpense) {
      throw new HttpError(404, 'Receipt not found');
    }
  }
  return r;
}

/**
 * Runs AI extraction on a stored receipt buffer.
 * Failure handling: timeout, API error, or invalid JSON NEVER loses the upload.
 * Marks extractionStatus = FAILED and logs the failure without receipt contents or personal data.
 */
async function runExtractionForReceipt(
  receipt: { id: string; organizationId: string; mimeType: string; storageKey: string },
  buf: Buffer,
  filename?: string,
  actorId?: string | null,
  ip?: string | null,
) {
  const extractor = getExtractor();
  const [org, activeAccounts] = await Promise.all([
    prisma.organization.findUniqueOrThrow({
      where: { id: receipt.organizationId },
      select: { timezone: true },
    }),
    prisma.glAccount.findMany({
      where: { organizationId: receipt.organizationId, active: true },
      select: { code: true, name: true, description: true },
      orderBy: { code: 'asc' },
    }),
  ]);

  try {
    const result = await extractor.extractReceipt({
      buffer: buf,
      mimeType: receipt.mimeType as AllowedReceiptMime,
      filename,
      accounts: activeAccounts,
      timezone: org.timezone,
    });

    const updated = await prisma.$transaction(async (tx) => {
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
        after: {
          status: 'DONE',
          model: extractor.modelName,
          overallConfidence: result.overallConfidence,
          flags: result.flags,
        },
        ip: ip ?? null,
      });
      return row;
    });
    return updated;
  } catch (err) {
    const reason = err instanceof Error ? err.name || 'ExtractionError' : 'UnknownError';
    console.warn(`[ai] extraction failed for receipt=${receipt.id} model=${extractor.modelName} reason=${reason}`);
    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.receipt.update({
        where: { id: receipt.id },
        data: {
          extractionStatus: 'FAILED',
          extractionModel: extractor.modelName,
        },
      });
      await audit(tx, {
        orgId: receipt.organizationId,
        actorId: actorId ?? null,
        action: 'receipt.extraction_failed',
        entityType: 'Receipt',
        entityId: receipt.id,
        after: { status: 'FAILED', model: extractor.modelName, reason },
        ip: ip ?? null,
      });
      return row;
    });
    return updated;
  }
}

// ── POST /corp/receipts (multipart upload) ──────────────────────────────────
receipts.post(
  '/corp/receipts',
  requireOrg,
  uploadLimiter,
  singleFileMiddleware,
  wrap(async (req, res) => {
    const file = req.file;
    if (!file || !file.buffer) {
      throw new HttpError(400, 'Attach a receipt image (JPEG, PNG, WebP) or PDF file in the "file" field');
    }

    const verified = verifyReceiptBuffer(file.buffer);
    const orgId = req.ctx.orgId!;
    const uploaderId = req.ctx.memberId!;
    const storageKey = makeStorageKey(orgId, verified.ext);

    await storage.put(storageKey, file.buffer);

    const created = await prisma.$transaction(async (tx) => {
      const r = await tx.receipt.create({
        data: {
          organizationId: orgId,
          uploaderId,
          storageKey,
          mimeType: verified.mimeType,
          sizeBytes: verified.sizeBytes,
          sha256: verified.sha256,
          pageCount: verified.pageCount,
          extractionStatus: 'PENDING',
        },
      });
      await audit(tx, {
        orgId,
        actorId: uploaderId,
        action: 'receipt.uploaded',
        entityType: 'Receipt',
        entityId: r.id,
        after: {
          mimeType: r.mimeType,
          sizeBytes: r.sizeBytes,
          sha256: r.sha256,
          pageCount: r.pageCount,
        },
        ip: clientIp(req),
      });
      return r;
    });

    const processed = await runExtractionForReceipt(
      created,
      file.buffer,
      file.originalname,
      uploaderId,
      clientIp(req),
    );

    res.status(201).json({
      id: processed.id,
      status: processed.extractionStatus,
      mimeType: processed.mimeType,
      sizeBytes: processed.sizeBytes,
      sha256: processed.sha256,
      pageCount: processed.pageCount,
      message:
        processed.extractionStatus === 'FAILED'
          ? 'Could not read this receipt automatically. Please fill in the details by hand; your receipt is still attached.'
          : undefined,
    });
  }),
);

// ── GET /corp/receipts/:id/file (authenticated stream) ──────────────────────
receipts.get(
  '/corp/receipts/:id/file',
  requireOrg,
  wrap(async (req, res) => {
    const r = await loadVisibleReceipt(req, req.params.id);
    let stream;
    try {
      stream = await storage.getStream(r.storageKey);
    } catch {
      throw new HttpError(404, 'Receipt file not found');
    }
    res.setHeader('Content-Type', r.mimeType);
    res.setHeader('Content-Length', String(r.sizeBytes));
    res.setHeader('Content-Disposition', `inline; filename="receipt-${r.id}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    stream.on('error', () => {
      if (!res.headersSent) res.status(404).json({ message: 'Receipt file not found' });
      else res.end();
    });
    stream.pipe(res);
  }),
);

// ── POST /corp/receipts/:id/extract (re-run; owner only) ────────────────────
receipts.post(
  '/corp/receipts/:id/extract',
  requireOrg,
  extractLimiter,
  wrap(async (req, res) => {
    const r = await loadVisibleReceipt(req, req.params.id);
    if (r.uploaderId !== req.ctx.memberId) {
      throw new HttpError(403, 'Only the person who uploaded this receipt can re-run extraction');
    }
    let buf: Buffer;
    try {
      buf = await storage.getBuffer(r.storageKey);
    } catch {
      throw new HttpError(404, 'Receipt file not found');
    }
    const processed = await runExtractionForReceipt(r, buf, undefined, req.ctx.memberId, clientIp(req));
    res.json({
      id: processed.id,
      status: processed.extractionStatus,
      message:
        processed.extractionStatus === 'FAILED'
          ? 'Could not read this receipt automatically. Please fill in the details by hand; your receipt is still attached.'
          : undefined,
    });
  }),
);

// ── GET /corp/receipts/:id/extraction ───────────────────────────────────────
receipts.get(
  '/corp/receipts/:id/extraction',
  requireOrg,
  wrap(async (req, res) => {
    const r = await loadVisibleReceipt(req, req.params.id);

    let parsed: ReceiptExtractionResult | null = null;
    if (r.extractedJson) {
      const check = ReceiptExtractionResultSchema.safeParse(r.extractedJson);
      if (check.success) parsed = check.data;
    }

    // Resolve suggestedAccount code to the current active account id + name for UI convenience
    let suggestedAccount: {
      id: string;
      code: string;
      name: string;
      reason: string;
      confidence: number;
    } | null = null;

    if (parsed?.suggestedAccount) {
      const acc = await prisma.glAccount.findFirst({
        where: {
          organizationId: req.ctx.orgId!,
          code: parsed.suggestedAccount.code,
          active: true,
        },
        select: { id: true, code: true, name: true },
      });
      if (acc) {
        suggestedAccount = {
          id: acc.id,
          code: acc.code,
          name: acc.name,
          reason: parsed.suggestedAccount.reason,
          confidence: parsed.suggestedAccount.confidence,
        };
      }
    }

    res.json({
      id: r.id,
      status: r.extractionStatus,
      mimeType: r.mimeType,
      sizeBytes: r.sizeBytes,
      sha256: r.sha256,
      pageCount: r.pageCount,
      expenseId: r.expenseId,
      model: r.extractionModel,
      fields: parsed?.fields ?? null,
      fieldConfidence: parsed?.fieldConfidence ?? null,
      overallConfidence: parsed?.overallConfidence ?? null,
      suggestedAccount,
      flags: parsed?.flags ?? [],
      message:
        r.extractionStatus === 'FAILED'
          ? 'Could not read this receipt automatically. Please fill in the details by hand; your receipt is still attached.'
          : null,
    });
  }),
);
