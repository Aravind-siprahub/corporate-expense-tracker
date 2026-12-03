// Fake receipts for the in-app test chat tests. The fake AI reader takes its answer from a line inside the file.
import { randomBytes } from 'crypto';

const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const receiptJson = (o: { merchant: string; amountMinor: number; invoice?: string; tax?: number | null; code?: string }) =>
  'FAKE_RECEIPT_JSON:' +
  JSON.stringify({
    fields: {
      merchant: o.merchant, expenseDate: yesterday, amountMinor: o.amountMinor, currency: 'INR', supplierGstin: null,
      invoiceNumber: o.invoice ?? null, paymentMethod: 'CARD', taxCgstMinor: null, taxSgstMinor: null, taxIgstMinor: null, taxTotalMinor: o.tax ?? null,
    },
    fieldConfidence: { merchant: 0.95, expenseDate: 0.95, amountMinor: 0.95, currency: 1, supplierGstin: 0.9, invoiceNumber: 0.9, paymentMethod: 0.9, taxCgstMinor: 0, taxSgstMinor: 0, taxIgstMinor: 0, taxTotalMinor: 0.9 },
    overallConfidence: 0.92,
    suggestedAccount: { code: o.code ?? '6200', reason: 'test', confidence: 0.9 },
    flags: [],
  });

export const png = (marker: string) => Buffer.concat([PNG_HEAD, Buffer.from(`\n${marker}\n${randomBytes(4).toString('hex')}`)]);
/** The same bytes every time, for the duplicate-receipt test. */
export const fixedPng = (marker: string) => Buffer.concat([PNG_HEAD, Buffer.from(`\n${marker}\n`)]);

/** A valid one-page PDF holding only a picture (a scanned receipt). `note` is a comment line the fake AI reads. */
export async function imagePdf(note = ''): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  const jpg = await sharp({ create: { width: 300, height: 400, channels: 3, background: '#eeeeee' } }).jpeg().toBuffer();
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let pos = 0;
  const push = (b: Buffer | string) => {
    const x = Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1');
    parts.push(x);
    pos += x.length;
  };
  push(`%PDF-1.4\n${note ? `%${note.replace(/\r?\n/g, ' ')}\n` : ''}`);
  offsets[1] = pos; push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  offsets[2] = pos; push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  offsets[3] = pos; push('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n');
  offsets[4] = pos; push(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width 300 /Height 400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`); push(jpg); push('\nendstream\nendobj\n');
  const content = 'q 300 0 0 400 0 0 cm /Im0 Do Q';
  offsets[5] = pos; push(`5 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
  const xref = pos;
  push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((n) => `${String(offsets[n]).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}
