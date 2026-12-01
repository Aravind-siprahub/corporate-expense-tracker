// Encrypts receipt files that were stored before RECEIPT_ENCRYPTION_KEY was set.
//
// Safe by design: every file is checked against the SHA-256 recorded when it was uploaded, a plaintext copy goes to a
// backup folder first, the sealed file is read back and compared before the step counts, and if anything fails the
// original is put back. Files already encrypted are only verified. Running it again is harmless.
//
// Run:  yarn workspace @repo/backend migrate-receipts            (dry run: changes nothing)
//       yarn workspace @repo/backend migrate-receipts --apply
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decryptReceipt, encryptReceipt, isEncrypted, type ReceiptKey } from './receiptCrypto';
import type { ReceiptStorage } from './storage';

export interface MigrationReceipt {
  id: string;
  storageKey: string;
  sha256: string;
}
export interface MigrationReport {
  encrypted: string[]; // receipt ids sealed in this run (or that would be, in a dry run)
  alreadyEncrypted: string[];
  missingFile: string[];
  hashMismatch: string[];
  failed: string[]; // sealed copy did not verify; the original was restored
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export async function migrateReceipts(opts: {
  receipts: MigrationReceipt[];
  base: ReceiptStorage; // storage without encryption on top
  keys: ReceiptKey[]; // current key first
  backupDir: string;
  apply: boolean;
  log?: (m: string) => void;
}): Promise<MigrationReport> {
  const { receipts, base, keys, backupDir, apply } = opts;
  const log = opts.log ?? (() => {});
  const r: MigrationReport = { encrypted: [], alreadyEncrypted: [], missingFile: [], hashMismatch: [], failed: [] };

  for (const rec of receipts) {
    let raw: Buffer;
    try {
      raw = await base.getBuffer(rec.storageKey);
    } catch {
      r.missingFile.push(rec.id);
      log(`missing file, skipped: ${rec.id}`);
      continue;
    }
    if (isEncrypted(raw)) {
      // Already sealed: confirm it opens with the keys we hold and still matches the recorded hash.
      try {
        if (sha(decryptReceipt(raw, keys)) === rec.sha256) r.alreadyEncrypted.push(rec.id);
        else r.hashMismatch.push(rec.id);
      } catch {
        r.failed.push(rec.id);
      }
      continue;
    }
    if (sha(raw) !== rec.sha256) {
      r.hashMismatch.push(rec.id);
      log(`does not match its recorded hash, left untouched: ${rec.id}`);
      continue;
    }
    if (!apply) {
      r.encrypted.push(rec.id);
      continue;
    }
    // 1. plaintext backup, 2. seal in place, 3. read back and compare, 4. restore the original on any problem.
    const backupFile = path.join(backupDir, rec.storageKey.replace(/\\/g, '/').replace(/^\/+/, ''));
    fs.mkdirSync(path.dirname(backupFile), { recursive: true });
    fs.writeFileSync(backupFile, raw);
    if (!fs.readFileSync(backupFile).equals(raw)) throw new Error(`Backup of ${rec.id} did not verify; stopping before any change`);
    try {
      await base.put(rec.storageKey, encryptReceipt(raw, keys[0]));
      const back = await base.getBuffer(rec.storageKey);
      if (!isEncrypted(back) || !decryptReceipt(back, keys).equals(raw)) throw new Error('read-back mismatch');
      r.encrypted.push(rec.id);
    } catch (err) {
      await base.put(rec.storageKey, raw);
      r.failed.push(rec.id);
      log(`could not seal ${rec.id}, original restored: ${(err as Error).message}`);
    }
  }
  return r;
}
