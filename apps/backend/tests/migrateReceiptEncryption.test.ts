import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateReceipts } from '../src/migrateReceiptEncryption';
import { decryptReceipt, encryptReceipt, isEncrypted } from '../src/receiptCrypto';
import type { ReceiptStorage } from '../src/storage';

class Mem implements ReceiptStorage {
  files = new Map<string, Buffer>();
  breakPutFor: string | null = null;
  async put(k: string, d: Buffer) {
    if (this.breakPutFor === k && isEncrypted(d)) {
      this.files.set(k, Buffer.from('garbage')); // a write that goes wrong
      return;
    }
    this.files.set(k, d);
  }
  async getBuffer(k: string) {
    const f = this.files.get(k);
    if (!f) throw new Error('missing');
    return f;
  }
  async getStream(): Promise<any> {
    throw new Error('unused');
  }
  async delete(k: string) {
    this.files.delete(k);
  }
}
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const key = { id: 1, key: randomBytes(32) };

describe('receipt encryption migration', () => {
  const mk = () => {
    const base = new Mem();
    const plain = [randomBytes(500), randomBytes(800), randomBytes(300)];
    const recs = plain.map((b, i) => ({ id: `r${i}`, storageKey: `org/f${i}.jpg`, sha256: sha(b) }));
    plain.forEach((b, i) => base.files.set(recs[i].storageKey, b));
    return { base, plain, recs, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'mig-')) };
  };

  it('a dry run changes nothing', async () => {
    const { base, plain, recs, dir } = mk();
    const r = await migrateReceipts({ receipts: recs, base, keys: [key], backupDir: dir, apply: false });
    assert.equal(r.encrypted.length, 3);
    assert.ok(recs.every((x, i) => base.files.get(x.storageKey)!.equals(plain[i])));
    assert.equal(fs.readdirSync(dir).length, 0);
  });

  it('seals every file, keeps a backup, and each file still opens to the exact original', async () => {
    const { base, plain, recs, dir } = mk();
    const r = await migrateReceipts({ receipts: recs, base, keys: [key], backupDir: dir, apply: true });
    assert.equal(r.encrypted.length, 3);
    recs.forEach((x, i) => {
      const stored = base.files.get(x.storageKey)!;
      assert.ok(isEncrypted(stored));
      assert.ok(decryptReceipt(stored, [key]).equals(plain[i]));
      assert.ok(fs.readFileSync(path.join(dir, x.storageKey)).equals(plain[i]), 'backup holds the original');
    });
  });

  it('running it twice is harmless', async () => {
    const { base, recs, dir } = mk();
    await migrateReceipts({ receipts: recs, base, keys: [key], backupDir: dir, apply: true });
    const again = await migrateReceipts({ receipts: recs, base, keys: [key], backupDir: dir, apply: true });
    assert.equal(again.encrypted.length, 0);
    assert.equal(again.alreadyEncrypted.length, 3);
  });

  it('puts the original back when the sealed copy does not verify', async () => {
    const { base, plain, recs, dir } = mk();
    base.breakPutFor = recs[1].storageKey;
    const r = await migrateReceipts({ receipts: recs, base, keys: [key], backupDir: dir, apply: true });
    assert.deepEqual(r.failed, ['r1']);
    assert.ok(base.files.get(recs[1].storageKey)!.equals(plain[1]), 'original restored');
    assert.equal(r.encrypted.length, 2);
  });

  it('never touches a file that does not match its recorded hash, or a missing one', async () => {
    const { base, plain, recs, dir } = mk();
    base.files.set(recs[0].storageKey, Buffer.from('changed on disk'));
    base.files.delete(recs[2].storageKey);
    const r = await migrateReceipts({ receipts: recs, base, keys: [key], backupDir: dir, apply: true });
    assert.deepEqual(r.hashMismatch, ['r0']);
    assert.deepEqual(r.missingFile, ['r2']);
    assert.equal(base.files.get(recs[0].storageKey)!.toString(), 'changed on disk');
    assert.ok(decryptReceipt(base.files.get(recs[1].storageKey)!, [key]).equals(plain[1]));
  });

  it('leaves files sealed with another key alone when that key is not available', async () => {
    const { base, recs, dir } = mk();
    base.files.set(recs[0].storageKey, encryptReceipt(Buffer.from('x'), { id: 2, key: randomBytes(32) }));
    const r = await migrateReceipts({ receipts: recs, base, keys: [key], backupDir: dir, apply: true });
    assert.deepEqual(r.failed, ['r0']);
  });
});
