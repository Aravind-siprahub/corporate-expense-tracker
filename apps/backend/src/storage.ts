import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { HttpError } from './lib';
import { decryptReceipt, encryptReceipt, readReceiptKey, type ReceiptKey } from './receiptCrypto';
import { S3Storage, readS3Config } from './s3Storage';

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

/**
 * Wraps any storage so files are encrypted before they are saved and decrypted when read (see receiptCrypto.ts).
 * Files saved before a key existed are still readable as they are.
 */
export class EncryptedStorage implements ReceiptStorage {
  constructor(
    private readonly inner: ReceiptStorage,
    private readonly keys: ReceiptKey[], // current key first
  ) {}
  async put(key: string, data: Buffer) {
    await this.inner.put(key, encryptReceipt(data, this.keys[0]));
  }
  async getBuffer(key: string) {
    return decryptReceipt(await this.inner.getBuffer(key), this.keys);
  }
  async getStream(key: string) {
    return Readable.from(await this.getBuffer(key));
  }
  delete(key: string) {
    return this.inner.delete(key);
  }
}

/**
 * Chooses where receipts live. STORAGE_DRIVER=local (default, a private folder) or s3 (a private S3-compatible bucket).
 * RECEIPT_ENCRYPTION_KEY turns on encryption of every file before it is stored. In production the key is required:
 * the server refuses to start rather than store receipts in the clear.
 */
/** The storage underneath encryption (disk or S3), used on its own by the encryption migration. */
export function createBaseStorage(env: NodeJS.ProcessEnv = process.env): ReceiptStorage {
  const driver = (env.STORAGE_DRIVER ?? 'local').trim().toLowerCase();
  let base: ReceiptStorage;
  if (driver === 's3') {
    const cfg = readS3Config(env);
    if (!cfg) throw new Error('STORAGE_DRIVER=s3 needs the S3_* settings');
    base = new S3Storage(cfg);
  } else if (driver === 'local') {
    base = new LocalDiskStorage();
  } else {
    throw new Error(`Unknown STORAGE_DRIVER "${driver}" (use local or s3)`);
  }
  return base;
}

export function createStorage(env: NodeJS.ProcessEnv = process.env): ReceiptStorage {
  const base = createBaseStorage(env);
  const key = readReceiptKey(env);
  if (!key) {
    if (env.NODE_ENV === 'production') throw new Error('RECEIPT_ENCRYPTION_KEY is required in production');
    return base;
  }
  const keys = [key];
  // An older key can stay available so files sealed with it remain readable after a key change.
  const prev = readReceiptKey({ RECEIPT_ENCRYPTION_KEY: env.RECEIPT_ENCRYPTION_KEY_PREVIOUS, RECEIPT_ENCRYPTION_KEY_ID: env.RECEIPT_ENCRYPTION_KEY_PREVIOUS_ID });
  if (prev) keys.push(prev);
  return new EncryptedStorage(base, keys);
}

export const storage: ReceiptStorage = createStorage();

/** Smallest picture that could possibly hold readable receipt text. */
export const RECEIPT_MIN_IMAGE_PX = 200;

/** Reads the pixel size from the file header (PNG, JPEG, WebP). Returns null when the header cannot be read. */
export function readImageSize(buf: Buffer, mime: AllowedReceiptMime): { width: number; height: number } | null {
  try {
    if (mime === 'image/png') {
      if (buf.length < 24) return null;
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (mime === 'image/jpeg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = buf[i + 1];
        if (marker === 0xff) {
          i++;
          continue;
        }
        // Start-of-frame markers carry the size (not C4, C8 or CC).
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        i += 2 + buf.readUInt16BE(i + 2);
      }
      return null;
    }
    if (mime === 'image/webp') {
      const kind = buf.subarray(12, 16).toString('ascii');
      if (kind === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (kind === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
      if (kind === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Checks that a stored receipt could actually be read, before any reading (OCR / AI) is attempted.
 * Returns a short reason code, or null when the file looks fine. PDFs are checked at upload (header and page count).
 */
export function receiptReadabilityProblem(buf: Buffer, mime: AllowedReceiptMime): 'UNREADABLE_IMAGE' | 'IMAGE_TOO_SMALL' | null {
  if (mime === 'application/pdf') return null;
  const size = readImageSize(buf, mime);
  if (!size || size.width < 1 || size.height < 1) return 'UNREADABLE_IMAGE';
  if (size.width < RECEIPT_MIN_IMAGE_PX || size.height < RECEIPT_MIN_IMAGE_PX) return 'IMAGE_TOO_SMALL';
  return null;
}
