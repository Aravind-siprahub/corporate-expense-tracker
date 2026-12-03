import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { applyRereadGstin, GroqExtractor } from '../src/ai/extractor';
import { receiptToGstinStrips, GSTIN_STRIP_WIDTH_PX } from '../src/ai/receiptImages';
import { isValidGstin } from '@repo/validators';

// The shop printed 33AABCR1718E1Z5; the first reading saw 33AAECR1718E1Z5 (a B looked like an E). Neither passes the GSTIN checksum
// (this is a sample receipt), so these tests use a number that does: the real check letter for 33AABCR1718E1Z is W.
const GOOD = '33AABCR1718E1ZW';
const MISREAD = '33AAECR1718E1ZW'; // one letter off: fails the checksum
const FIELDS = {
  merchant: 'Reliance Smart Supermarket',
  expenseDate: '2026-11-24',
  amountMinor: 64260,
  currency: 'INR',
  supplierGstin: MISREAD,
  invoiceNumber: 'RRL/CHN/0948732',
  paymentMethod: 'UPI' as const,
  taxCgstMinor: null,
  taxSgstMinor: null,
  taxIgstMinor: null,
  taxTotalMinor: null,
};
const CONF = { merchant: 0.9, expenseDate: 0.9, amountMinor: 0.9, currency: 1, supplierGstin: 0.8, invoiceNumber: 0.9, paymentMethod: 0.9, taxCgstMinor: 0, taxSgstMinor: 0, taxIgstMinor: 0, taxTotalMinor: 0 };
const FIRST = { fields: FIELDS, fieldConfidence: CONF, overallConfidence: 0.9, suggestedAccount: null, flags: [] };
const reply = (content: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });

const base = (flags: string[], gstin: string | null = null) => ({
  fields: { ...FIELDS, supplierGstin: gstin },
  fieldConfidence: { ...CONF, supplierGstin: gstin ? 0.8 : 0 },
  overallConfidence: 0.9,
  suggestedAccount: null,
  flags,
});

async function photo(w = 1000, h = 1500) {
  return sharp({ create: { width: w, height: h, channels: 3, background: '#dddddd' } }).png().toBuffer();
}
const input = async () => ({ buffer: await photo(), mimeType: 'image/png' as const, accounts: [], timezone: 'Asia/Kolkata' });

describe('the test numbers behave as described', () => {
  it('uses a number that passes and one that fails', () => {
    assert.equal(isValidGstin(GOOD), true);
    assert.equal(isValidGstin(MISREAD), false);
  });
});

describe('merging a second GSTIN reading', () => {
  it('uses the second reading when it passes the checksum, and drops the invalid warning', () => {
    const r = applyRereadGstin(base(['INVALID_GSTIN', `PRINTED_GSTIN:${MISREAD}`, 'TAX_MISMATCH']), GOOD);
    assert.equal(r.fields.supplierGstin, GOOD);
    assert.equal(r.fieldConfidence.supplierGstin, 0.9);
    assert.deepEqual(r.flags, ['TAX_MISMATCH']);
  });
  it('keeps the field empty when the second reading also fails, and shows the second reading as the printed value', () => {
    const r = applyRereadGstin(base(['INVALID_GSTIN', `PRINTED_GSTIN:${MISREAD}`]), '33AABCR1718E1Z5');
    assert.equal(r.fields.supplierGstin, null);
    assert.ok(r.flags.includes('INVALID_GSTIN'));
    assert.deepEqual(r.flags.filter((f) => f.startsWith('PRINTED_GSTIN:')), ['PRINTED_GSTIN:33AABCR1718E1Z5']);
  });
  it('cleans spaces and lower case in the second reading', () => {
    assert.equal(applyRereadGstin(base(['INVALID_GSTIN']), '33aabcr 1718 e1zw').fields.supplierGstin, GOOD);
  });
  it('changes nothing without a usable second reading, or when the first reading was fine', () => {
    const bad = base(['INVALID_GSTIN', `PRINTED_GSTIN:${MISREAD}`]);
    assert.deepEqual(applyRereadGstin(bad, null), bad);
    assert.deepEqual(applyRereadGstin(bad, 'TOO SHORT'), bad);
    const fine = base([], GOOD);
    assert.deepEqual(applyRereadGstin(fine, '27AAPFU0939F1ZV'), fine);
  });
});

describe('enlarged strips of a photographed receipt', () => {
  it('makes a top strip and a bottom strip at a readable width', async () => {
    const strips = await receiptToGstinStrips(await photo(), 'image/png');
    assert.equal(strips.length, 2);
    for (const s of strips) assert.equal((await sharp(s).metadata()).width, GSTIN_STRIP_WIDTH_PX);
  });
  it('skips PDFs and tiny pictures', async () => {
    assert.deepEqual(await receiptToGstinStrips(Buffer.from('%PDF-1.4'), 'application/pdf'), []);
    assert.deepEqual(await receiptToGstinStrips(await photo(100, 100), 'image/png'), []);
  });
});

describe('Groq reading with a second look at the GSTIN', () => {
  it('asks again with enlarged strips when the GSTIN fails, and keeps the corrected number', async () => {
    const calls: any[] = [];
    const ex = new GroqExtractor({
      apiKey: 'k',
      fetchImpl: (async (_u: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        calls.push(body);
        return calls.length === 1 ? reply(FIRST) : reply({ supplierGstin: GOOD });
      }) as never,
    });
    const r = await ex.extractReceipt(await input());
    assert.equal(calls.length, 2);
    assert.equal(calls[1].messages[1].content.filter((p: any) => p.type === 'image_url').length, 2, 'top and bottom strips');
    assert.equal(r.fields.supplierGstin, GOOD);
    assert.ok(!r.flags.includes('INVALID_GSTIN'));
  });
  it('does not ask again when the first GSTIN is fine or absent', async () => {
    for (const gstin of [GOOD, null]) {
      let n = 0;
      const ex = new GroqExtractor({ apiKey: 'k', fetchImpl: (async () => (n++, reply({ ...FIRST, fields: { ...FIELDS, supplierGstin: gstin } }))) as never });
      await ex.extractReceipt(await input());
      assert.equal(n, 1);
    }
  });
  it('keeps the first result when the second look fails', async () => {
    let n = 0;
    const ex = new GroqExtractor({ apiKey: 'k', fetchImpl: (async () => (++n === 1 ? reply(FIRST) : new Response('{}', { status: 500 }))) as never });
    const r = await ex.extractReceipt(await input());
    assert.equal(r.fields.supplierGstin, null);
    assert.ok(r.flags.includes('INVALID_GSTIN'));
    assert.ok(r.flags.includes(`PRINTED_GSTIN:${MISREAD}`));
  });
});
