import path from 'node:path';
import prisma from '@repo/db';
import { migrateReceipts } from './migrateReceiptEncryption';
import { readReceiptKey, type ReceiptKey } from './receiptCrypto';
import { createBaseStorage } from './storage';

(async () => {
  const apply = process.argv.includes('--apply');
  const current = readReceiptKey();
  if (!current) throw new Error('Set RECEIPT_ENCRYPTION_KEY first (see .env.example). Nothing was changed.');
  const keys: ReceiptKey[] = [current];
  const prev = readReceiptKey({ RECEIPT_ENCRYPTION_KEY: process.env.RECEIPT_ENCRYPTION_KEY_PREVIOUS, RECEIPT_ENCRYPTION_KEY_ID: process.env.RECEIPT_ENCRYPTION_KEY_PREVIOUS_ID });
  if (prev) keys.push(prev);

  const receipts = await prisma.receipt.findMany({ where: { fileDeletedAt: null }, select: { id: true, storageKey: true, sha256: true } });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.resolve(__dirname, '../../../.local/backups', `receipts-before-encryption-${stamp}`);
  const r = await migrateReceipts({ receipts, base: createBaseStorage(), keys, backupDir, apply, log: console.log });

  console.log(apply ? 'APPLIED' : 'DRY RUN (nothing changed; add --apply)');
  console.log(`receipts: ${receipts.length} | ${apply ? 'sealed' : 'would seal'}: ${r.encrypted.length} | already encrypted: ${r.alreadyEncrypted.length} | missing file: ${r.missingFile.length} | hash mismatch: ${r.hashMismatch.length} | failed (restored): ${r.failed.length}`);
  if (apply && r.encrypted.length) console.log('Plaintext backup:', backupDir, '\nDelete it once you have confirmed the receipts open, because it holds unencrypted copies.');
  process.exitCode = r.failed.length || r.hashMismatch.length ? 1 : 0;
})()
  .catch((e) => {
    console.error('ABORTED:', (e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
