// Encrypts receipt files before they are stored, whichever storage is used (disk or an S3-compatible bucket).
// AES-256-GCM: the file is unreadable and tamper-evident without the key. The key lives only in the backend environment.
//
// Stored layout: "RCP1" (4 bytes) | key id (1 byte) | iv (12) | auth tag (16) | ciphertext.
// The key id leaves room to rotate keys later: new files use the newest key and old files name the key that sealed them.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const MAGIC = Buffer.from('RCP1', 'ascii');
const HEADER = MAGIC.length + 1 + 12 + 16;

export interface ReceiptKey {
  id: number; // 1..255
  key: Buffer; // 32 bytes
}

/** Reads RECEIPT_ENCRYPTION_KEY (base64 of 32 random bytes). Returns null when it is not set. */
export function readReceiptKey(env: NodeJS.ProcessEnv = process.env): ReceiptKey | null {
  const raw = env.RECEIPT_ENCRYPTION_KEY?.trim();
  if (!raw) return null;
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('RECEIPT_ENCRYPTION_KEY must be 32 random bytes, base64-encoded');
  const id = Number(env.RECEIPT_ENCRYPTION_KEY_ID ?? 1);
  if (!Number.isInteger(id) || id < 1 || id > 255) throw new Error('RECEIPT_ENCRYPTION_KEY_ID must be a whole number from 1 to 255');
  return { id, key };
}

export const isEncrypted = (data: Buffer) => data.length >= HEADER && data.subarray(0, MAGIC.length).equals(MAGIC);

export function encryptReceipt(plain: Buffer, k: ReceiptKey): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', k.key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, Buffer.from([k.id]), iv, cipher.getAuthTag(), body]);
}

/** `keys` are every key that may have sealed a file (current first). A file that was never encrypted is returned as it is. */
export function decryptReceipt(data: Buffer, keys: ReceiptKey[]): Buffer {
  if (!isEncrypted(data)) return data;
  const id = data[MAGIC.length];
  const k = keys.find((x) => x.id === id);
  if (!k) throw new Error(`No key is available for receipt key id ${id}`);
  const ivStart = MAGIC.length + 1;
  const decipher = createDecipheriv('aes-256-gcm', k.key, data.subarray(ivStart, ivStart + 12));
  decipher.setAuthTag(data.subarray(ivStart + 12, HEADER));
  return Buffer.concat([decipher.update(data.subarray(HEADER)), decipher.final()]);
}
