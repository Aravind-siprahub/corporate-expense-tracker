import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { HttpError } from './lib';

export type AllowedReceiptMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

export const RECEIPT_MAX_BYTES = 10 * 1024 * 1024; // 10 MB
export const RECEIPT_MAX_PDF_PAGES = 5;

export interface VerifiedReceiptFile {
  mimeType: AllowedReceiptMime;
  ext: 'jpg' | 'png' | 'webp' | 'pdf';
  sizeBytes: number;
  sha256: string;
  pageCount: number;
}

/**
 * Inspects actual file content (magic bytes), never trusting the filename extension or client Content-Type.
 * Enforces: JPEG, PNG, WebP, or PDF only; max 10 MB; PDF max 5 pages.
 */
export function verifyReceiptBuffer(buf: Buffer): VerifiedReceiptFile {
  if (!buf || buf.length === 0) {
    throw new HttpError(400, 'The uploaded file is empty');
  }
  if (buf.length > RECEIPT_MAX_BYTES) {
    throw new HttpError(400, 'Receipt files must be 10 MB or smaller');
  }

  let mimeType: AllowedReceiptMime | null = null;
  let ext: VerifiedReceiptFile['ext'] | null = null;

  // JPEG: FF D8 FF
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    mimeType = 'image/jpeg';
    ext = 'jpg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  else if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    mimeType = 'image/png';
    ext = 'png';
  }
  // WebP: "RIFF" .... "WEBP"
  else if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    mimeType = 'image/webp';
    ext = 'webp';
  }
  // PDF: "%PDF-"
  else if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    mimeType = 'application/pdf';
    ext = 'pdf';
  }

  if (!mimeType || !ext) {
    throw new HttpError(400, 'Only JPEG, PNG, WebP images and PDF files are accepted');
  }

  let pageCount = 1;
  if (mimeType === 'application/pdf') {
    pageCount = countPdfPages(buf);
    if (pageCount > RECEIPT_MAX_PDF_PAGES) {
      throw new HttpError(400, `PDF receipts can have at most ${RECEIPT_MAX_PDF_PAGES} pages (this file has ${pageCount})`);
    }
  }

  const sha256 = createHash('sha256').update(buf).digest('hex');
  return { mimeType, ext, sizeBytes: buf.length, sha256, pageCount };
}

/** Counts `/Type /Page` objects (excluding `/Type /Pages`) in a PDF buffer. */
export function countPdfPages(buf: Buffer): number {
  const text = buf.toString('latin1');
  const matches = text.match(/\/Type\s*\/Page\b(?!s)/g);
  return matches && matches.length > 0 ? matches.length : 1;
}

export interface ReceiptStorage {
  put(key: string, data: Buffer): Promise<void>;
  getBuffer(key: string): Promise<Buffer>;
  getStream(key: string): Promise<Readable>;
  delete(key: string): Promise<void>;
}

/**
 * Local-disk receipt storage in a private folder (.local/receipts, git-ignored).
 * Keys are validated so path traversal outside the root is impossible.
 */
export class LocalDiskStorage implements ReceiptStorage {
  private readonly root: string;

  constructor(rootDir?: string) {
    // Resolve relative to repo root (.local/receipts)
    this.root = path.resolve(rootDir ?? path.join(__dirname, '../../../.local/receipts'));
  }

  private resolveSafe(key: string): string {
    const clean = key.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.includes('..')) {
      throw new Error('Invalid storage key');
    }
    const target = path.resolve(this.root, clean);
    const rel = path.relative(this.root, target);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Invalid storage key');
    }
    return target;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const file = this.resolveSafe(key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, data);
  }

  async getBuffer(key: string): Promise<Buffer> {
    const file = this.resolveSafe(key);
    return fs.readFile(file);
  }

  async getStream(key: string): Promise<Readable> {
    const file = this.resolveSafe(key);
    await fs.access(file);
    return createReadStream(file);
  }

  async delete(key: string): Promise<void> {
    const file = this.resolveSafe(key);
    await fs.unlink(file).catch(() => undefined);
  }
}

export function makeStorageKey(organizationId: string, ext: string): string {
  const id = `${Date.now().toString(36)}-${randomBytes(8).toString('hex')}`;
  return `${organizationId}/${id}.${ext}`;
}

export const storage: ReceiptStorage = new LocalDiskStorage();
