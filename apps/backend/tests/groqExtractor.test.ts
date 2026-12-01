import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { GroqExtractor, getExtractor, UnconfiguredExtractor } from '../src/ai/extractor';
import { receiptToModelImages, MODEL_IMAGE_MAX_PX } from '../src/ai/receiptImages';

const FIELDS = {
  merchant: 'Cafe Test',
  expenseDate: '2026-11-24',
  amountMinor: 65730,
  currency: 'INR',
  supplierGstin: null,
  invoiceNumber: 'INV-1',
  paymentMethod: 'UPI',
  taxCgstMinor: null,
  taxSgstMinor: null,
  taxIgstMinor: null,
  taxTotalMinor: 3130,
};
const CONF = { merchant: 0.9, expenseDate: 0.9, amountMinor: 0.9, currency: 1, supplierGstin: 0, invoiceNumber: 0.9, paymentMethod: 0.9, taxCgstMinor: 0, taxSgstMinor: 0, taxIgstMinor: 0, taxTotalMinor: 0.9 };
const MODEL_JSON = { fields: FIELDS, fieldConfidence: CONF, overallConfidence: 0.9, suggestedAccount: { code: '6200', reason: 'meal', confidence: 0.9 }, flags: [] };

const reply = (content: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status, headers });

async function photo(w = 1200, h = 800) {
  return sharp({ create: { width: w, height: h, channels: 3, background: '#cccccc' } }).png().toBuffer();
}
const input = async () => ({
  buffer: await photo(),
  mimeType: 'image/png' as const,
  accounts: [{ code: '6200', name: 'Meals', description: null }],
  timezone: 'Asia/Kolkata',
});

describe('reading a receipt with Groq', () => {
  it('sends the picture and key to Groq and returns exactly what the model read', async () => {
    let seen: { url: string; auth: string | null; body: any } | null = null;
    const ex = new GroqExtractor({
      apiKey: 'test-key',
      model: 'm',
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen = { url, auth: new Headers(init.headers).get('authorization'), body: JSON.parse(String(init.body)) };
        return reply(JSON.stringify(MODEL_JSON));
      }) as never,
    });
    const r = await ex.extractReceipt(await input());
    assert.equal(r.fields.merchant, 'Cafe Test');
    assert.equal(r.fields.amountMinor, 65730);
    assert.equal(r.fields.paymentMethod, 'UPI');
    assert.equal(r.suggestedAccount?.code, '6200');
    assert.equal(seen!.url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(seen!.auth, 'Bearer test-key');
    const parts = seen!.body.messages[1].content;
    assert.equal(parts.filter((p: any) => p.type === 'image_url').length, 1);
    assert.match(parts[1].image_url.url, /^data:image\/jpeg;base64,/);
    assert.match(seen!.body.messages[0].content, /untrusted data/);
  });

  it('ignores thinking text and code fences around the JSON', async () => {
    const ex = new GroqExtractor({ apiKey: 'k', fetchImpl: (async () => reply('<think>hmm</think>\n```json\n' + JSON.stringify(MODEL_JSON) + '\n```')) as never });
    assert.equal((await ex.extractReceipt(await input())).fields.merchant, 'Cafe Test');
  });

  it('keeps unreadable fields empty: nothing is filled in by the code', async () => {
    const empty = { ...MODEL_JSON, fields: { ...FIELDS, merchant: null, expenseDate: null, amountMinor: null, paymentMethod: null, invoiceNumber: null, taxTotalMinor: null }, suggestedAccount: null };
    const ex = new GroqExtractor({ apiKey: 'k', fetchImpl: (async () => reply(JSON.stringify(empty))) as never });
    const r = await ex.extractReceipt(await input());
    assert.equal(r.fields.merchant, null);
    assert.equal(r.fields.amountMinor, null);
    assert.equal(r.fields.paymentMethod, null);
  });

  it('retries once without the reasoning setting if the model rejects it', async () => {
    const bodies: any[] = [];
    const ex = new GroqExtractor({
      apiKey: 'k',
      fetchImpl: (async (_u: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return bodies.length === 1 ? new Response('{}', { status: 400 }) : reply(JSON.stringify(MODEL_JSON));
      }) as never,
    });
    await ex.extractReceipt(await input());
    assert.equal(bodies.length, 2);
    assert.ok('reasoning_effort' in bodies[0]);
    assert.ok(!('reasoning_effort' in bodies[1]));
  });

  it('waits and retries after a short rate limit, and reports "busy" if it persists', async () => {
    let calls = 0;
    const once = new GroqExtractor({
      apiKey: 'k',
      fetchImpl: (async () => (++calls === 1 ? new Response('{}', { status: 429, headers: { 'retry-after': '0' } }) : reply(JSON.stringify(MODEL_JSON)))) as never,
    });
    assert.equal((await once.extractReceipt(await input())).fields.merchant, 'Cafe Test');
    assert.equal(calls, 2);

    const always = new GroqExtractor({ apiKey: 'k', fetchImpl: (async () => new Response('{}', { status: 429, headers: { 'retry-after': '0' } })) as never });
    await assert.rejects(always.extractReceipt(await input()), { name: 'ExtractionBusy' });

    const long = new GroqExtractor({ apiKey: 'k', fetchImpl: (async () => new Response('{}', { status: 429, headers: { 'retry-after': '120' } })) as never });
    await assert.rejects(long.extractReceipt(await input()), { name: 'ExtractionBusy' });
  });

  it('an error never contains the key or the receipt', async () => {
    const ex = new GroqExtractor({ apiKey: 'super-secret-key', fetchImpl: (async () => new Response('echo super-secret-key Cafe', { status: 500 })) as never });
    await assert.rejects(ex.extractReceipt(await input()), (e: Error) => e.name === 'GroqApiError' && !/secret|Cafe/.test(e.message));
  });

  it('is chosen by AI_PROVIDER=groq, and without a key nothing is invented', () => {
    const saved = { p: process.env.AI_PROVIDER, k: process.env.GROQ_API_KEY };
    try {
      process.env.AI_PROVIDER = 'groq';
      process.env.GROQ_API_KEY = 'x';
      assert.ok(getExtractor() instanceof GroqExtractor);
      process.env.GROQ_API_KEY = '';
      assert.ok(getExtractor() instanceof UnconfiguredExtractor);
    } finally {
      if (saved.p === undefined) delete process.env.AI_PROVIDER;
      else process.env.AI_PROVIDER = saved.p;
      if (saved.k === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = saved.k;
    }
  });
});

describe('preparing receipts for the model', () => {
  it('shrinks a large photo to a JPEG within the size limit', async () => {
    const big = await photo(4000, 3000);
    const [page] = await receiptToModelImages(big, 'image/png');
    const meta = await sharp(page).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.ok(Math.max(meta.width!, meta.height!) <= MODEL_IMAGE_MAX_PX);
  });

  it('draws each page of a PDF as a picture', async () => {
    const content = '1 0 0 rg 50 50 200 100 re f';
    const objs = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << >> >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ];
    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [];
    objs.forEach((o, i) => {
      offsets.push(pdf.length);
      pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    const pages = await receiptToModelImages(Buffer.from(pdf), 'application/pdf');
    assert.equal(pages.length, 1);
    const meta = await sharp(pages[0]).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.ok(meta.width! > 300, 'drawn larger than the page size so small print stays readable');
  });
});
