// Turns an uploaded receipt (a photo or a PDF) into a few small JPEG pictures that a vision model can read.
// Phone photos are often several MB, which vision services reject, so pictures are shrunk first. A PDF is drawn
// page by page, so scanned and digital PDFs are both handled the same way.
import sharp from 'sharp';
import type { AllowedReceiptMime } from '../storage';

/** Longest side of the pictures sent to the model. Large enough for small print, small enough to upload quickly. */
export const MODEL_IMAGE_MAX_PX = 1600;
/** Vision services take a handful of pictures per request; a receipt never needs more than this. */
export const MODEL_MAX_PAGES = 3;
const PDF_RENDER_WIDTH_PX = 1400;

async function shrink(input: Buffer): Promise<Buffer> {
  return sharp(input, { failOn: 'none' })
    .rotate() // respect the phone's orientation setting
    .resize({ width: MODEL_IMAGE_MAX_PX, height: MODEL_IMAGE_MAX_PX, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }) // transparent areas (PNG, PDF) become white, not black
    .jpeg({ quality: 82 })
    .toBuffer();
}

async function renderPdfPages(pdf: Buffer): Promise<Buffer[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { createCanvas } = await import('@napi-rs/canvas');
  const task = pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true, verbosity: 0 });
  const doc = await task.promise;
  try {
    const pages: Buffer[] = [];
    const count = Math.min(doc.numPages, MODEL_MAX_PAGES);
    for (let n = 1; n <= count; n++) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: PDF_RENDER_WIDTH_PX / base.width });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // pdf.js accepts the canvas objects of @napi-rs/canvas, but its types name the browser's.
      await page.render({ canvasContext: ctx as never, canvas: canvas as never, viewport }).promise;
      pages.push(await shrink(canvas.toBuffer('image/png')));
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/** Returns the receipt as JPEG pictures (one per page, at most MODEL_MAX_PAGES). Throws if the file cannot be drawn. */
export async function receiptToModelImages(buffer: Buffer, mimeType: AllowedReceiptMime): Promise<Buffer[]> {
  if (mimeType === 'application/pdf') return renderPdfPages(buffer);
  return [await shrink(buffer)];
}
