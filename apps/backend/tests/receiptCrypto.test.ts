import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { decryptReceipt, encryptReceipt, isEncrypted, readReceiptKey } from '../src/receiptCrypto';

const key = (id = 1) => ({ id, key: randomBytes(32) });

describe('receipt encryption', () => {
  it('round-trips a file and the stored bytes are not the original', () => {
    const k = key();
    const plain = Buffer.from('%PDF-1.4 receipt for City Mart total 657.30');
    const sealed = encryptReceipt(plain, k);
    assert.ok(isEncrypted(sealed));
    assert.ok(!sealed.includes(Buffer.from('City Mart')), 'the contents are not readable in the stored file');
    assert.deepEqual(decryptReceipt(sealed, [k]), plain);
  });
  it('uses a fresh random value each time', () => {
    const k = key();
    const a = encryptReceipt(Buffer.from('same'), k);
    const b = encryptReceipt(Buffer.from('same'), k);
    assert.notDeepEqual(a, b);
  });
  it('fails if the file was changed or the key is wrong', () => {
    const k = key();
    const sealed = encryptReceipt(Buffer.from('hello receipt'), k);
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] ^= 1;
    assert.throws(() => decryptReceipt(tampered, [k]));
    assert.throws(() => decryptReceipt(sealed, [key(1)]));
    assert.throws(() => decryptReceipt(sealed, [key(2)]), /No key is available/);
  });
  it('lets older files (stored before a key was set) be read as they are', () => {
    const plain = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    assert.ok(!isEncrypted(plain));
    assert.deepEqual(decryptReceipt(plain, [key()]), plain);
  });
  it('finds the right key by id, so keys can be rotated', () => {
    const oldK = key(1);
    const newK = key(2);
    const sealed = encryptReceipt(Buffer.from('old file'), oldK);
    assert.deepEqual(decryptReceipt(sealed, [newK, oldK]), Buffer.from('old file'));
  });
  it('reads the key from the environment and rejects a badly sized one', () => {
    assert.equal(readReceiptKey({}), null);
    const good = readReceiptKey({ RECEIPT_ENCRYPTION_KEY: randomBytes(32).toString('base64') });
    assert.equal(good?.key.length, 32);
    assert.throws(() => readReceiptKey({ RECEIPT_ENCRYPTION_KEY: randomBytes(16).toString('base64') }), /32 random bytes/);
    assert.throws(() => readReceiptKey({ RECEIPT_ENCRYPTION_KEY: randomBytes(32).toString('base64'), RECEIPT_ENCRYPTION_KEY_ID: '300' }));
  });
});
