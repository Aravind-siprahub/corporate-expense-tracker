import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readImageSize, receiptReadabilityProblem } from '../src/storage';
import { FakeExtractor, UnconfiguredExtractor, getExtractor, sanitizeExtraction, setExtractorForTests } from '../src/ai/extractor';

function png(w: number, h: number) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}
function jpeg(w: number, h: number) {
  // SOI, an APP0 segment, then a start-of-frame segment holding the size.
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Array(14).fill(0)]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
}

describe('checking a receipt picture before it is read', () => {
  afterEach(() => setExtractorForTests(null));

  it('reads the size of PNG and JPEG pictures', () => {
    assert.deepEqual(readImageSize(png(1200, 1600), 'image/png'), { width: 1200, height: 1600 });
    assert.deepEqual(readImageSize(jpeg(3024, 4032), 'image/jpeg'), { width: 3024, height: 4032 });
  });
  it('accepts a normal phone photo', () => {
    assert.equal(receiptReadabilityProblem(jpeg(3024, 4032), 'image/jpeg'), null);
    assert.equal(receiptReadabilityProblem(png(900, 1200), 'image/png'), null);
  });
  it('rejects a tiny picture, such as a 1x1 dot', () => {
    assert.equal(receiptReadabilityProblem(png(1, 1), 'image/png'), 'IMAGE_TOO_SMALL');
    assert.equal(receiptReadabilityProblem(jpeg(150, 4000), 'image/jpeg'), 'IMAGE_TOO_SMALL');
  });
  it('rejects a file whose header cannot be read', () => {
    assert.equal(receiptReadabilityProblem(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png'), 'UNREADABLE_IMAGE');
    assert.equal(receiptReadabilityProblem(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'), 'UNREADABLE_IMAGE');
  });
  it('leaves PDFs to the upload checks', () => {
    assert.equal(receiptReadabilityProblem(Buffer.from('%PDF-1.4'), 'application/pdf'), null);
  });
});

describe('which reader is used', () => {
  const saved = { p: process.env.AI_PROVIDER, e: process.env.NODE_ENV };
  afterEach(() => {
    if (saved.p === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = saved.p;
    (process.env as Record<string, string | undefined>).NODE_ENV = saved.e;
  });

  it('with nothing configured, a receipt is never invented: reading fails and text still works', async () => {
    delete process.env.AI_PROVIDER;
    const ex = getExtractor();
    assert.ok(ex instanceof UnconfiguredExtractor);
    await assert.rejects(ex.extractReceipt(), { name: 'ExtractionNotConfigured' });
    const parsed = await ex.parseText({ text: 'Spent Rs 450 on a taxi', accounts: [], timezone: 'Asia/Kolkata' });
    assert.equal(parsed.amountMinor, 45_000);
  });
  it('the fake reader only runs when asked for by name, and never in production', () => {
    process.env.AI_PROVIDER = 'fake';
    assert.ok(getExtractor() instanceof FakeExtractor);
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    assert.ok(getExtractor() instanceof UnconfiguredExtractor);
  });
});

describe('payment method on a receipt', () => {
  it('is kept only when the receipt shows it, and is optional for receipts read earlier', async () => {
    const base = {
      fields: { merchant: 'Cafe', expenseDate: null, amountMinor: 12000, currency: 'INR', supplierGstin: null, invoiceNumber: null, taxCgstMinor: null, taxSgstMinor: null, taxIgstMinor: null, taxTotalMinor: null },
      fieldConfidence: { merchant: 0.9, expenseDate: 0, amountMinor: 0.9, currency: 1, supplierGstin: 0, invoiceNumber: 0, taxCgstMinor: 0, taxSgstMinor: 0, taxIgstMinor: 0, taxTotalMinor: 0 },
      overallConfidence: 0.8,
      suggestedAccount: null,
      flags: [],
    };
    const opts = { accounts: [], timezone: 'Asia/Kolkata' };
    assert.equal(sanitizeExtraction({ ...base, fields: { ...base.fields, paymentMethod: 'UPI' }, fieldConfidence: { ...base.fieldConfidence, paymentMethod: 0.9 } }, opts).fields.paymentMethod, 'UPI');
    assert.equal(sanitizeExtraction(base, opts).fields.paymentMethod, undefined, 'older receipts without the field still load');
    assert.throws(() => sanitizeExtraction({ ...base, fields: { ...base.fields, paymentMethod: 'BITCOIN' } }, opts));
  });
});
