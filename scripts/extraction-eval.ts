// Offline accuracy evaluation harness for receipt extraction (PRD section 18.4).
// Reads a folder of receipt images/PDFs plus a ground-truth CSV:
//   file,merchant,date,amount,gstin,account_code
// Runs the configured AI extractor (AI_PROVIDER=fake|claude) and prints per-field accuracy,
// latency, and (when reported by the provider) token usage per receipt.
//
// Usage:
//   npx dotenv -e .env -- npx tsx scripts/extraction-eval.ts --dir <folder> --csv <ground-truth.csv> [--accounts <accounts.json>]
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getExtractor, type ActiveAccount } from '../apps/backend/src/ai/extractor';
import { verifyReceiptBuffer } from '../apps/backend/src/storage';
import { parseCsv } from '../apps/backend/src/csv';

interface GroundTruthRow {
  file: string;
  merchant: string;
  date: string;
  /** Amount in paise (or rupees if decimal/small; parsed by parseAmountToPaise). */
  amountMinor: number | null;
  gstin: string;
  accountCode: string;
}

const DEFAULT_ACCOUNTS: ActiveAccount[] = [
  { code: '6100', name: 'Travel & Conveyance', description: 'Taxis, cabs, Uber, Ola, auto, flights, trains, fuel' },
  { code: '6200', name: 'Meals & Entertainment', description: 'Client meals, restaurants, cafes, team lunch, dinner' },
  { code: '6300', name: 'Lodging & Hotels', description: 'Hotel stays and accommodation during business travel' },
  { code: '6400', name: 'Office & Software', description: 'Stationery, software subscriptions, internet, telecom' },
];

function parseArgs(argv: string[]) {
  let dir = '';
  let csv = '';
  let accountsFile = '';
  let amountUnit: 'rupees' | 'paise' = 'rupees';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir' && argv[i + 1]) dir = argv[++i];
    else if (a === '--csv' && argv[i + 1]) csv = argv[++i];
    else if (a === '--accounts' && argv[i + 1]) accountsFile = argv[++i];
    else if (a === '--unit' && argv[i + 1]) amountUnit = argv[++i] === 'paise' ? 'paise' : 'rupees';
  }
  if (!dir || !csv) {
    console.error(
      'Usage: npx dotenv -e .env -- npx tsx scripts/extraction-eval.ts --dir <receipts-folder> --csv <ground-truth.csv> [--accounts <accounts.json>] [--unit rupees|paise]',
    );
    process.exit(1);
  }
  return { dir, csv, accountsFile, amountUnit };
}

function parseAmountToPaise(raw: string, unit: 'rupees' | 'paise'): number | null {
  const cleaned = raw.replace(/[₹,\s]/g, '').trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  return unit === 'paise' ? Math.round(n) : Math.round(n * 100);
}

function normMerchant(s: string | null | undefined): string {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function merchantsMatch(expected: string, actual: string | null | undefined): boolean {
  const e = normMerchant(expected);
  const a = normMerchant(actual);
  if (!e && !a) return true;
  if (!e || !a) return false;
  return a === e || a.includes(e) || e.includes(a);
}

async function main() {
  const { dir, csv, accountsFile, amountUnit } = parseArgs(process.argv.slice(2));
  const csvText = await fs.readFile(csv, 'utf8');
  const table = parseCsv(csvText).filter((r) => r.some((c) => c.trim() !== ''));
  if (table.length < 2) {
    throw new Error('Ground-truth CSV must contain a header row (file,merchant,date,amount,gstin,account_code) and at least one row');
  }

  const header = table[0].map((h) => h.trim().toLowerCase());
  const idx = (col: string) => header.indexOf(col);
  for (const required of ['file', 'merchant', 'date', 'amount', 'gstin', 'account_code']) {
    if (idx(required) < 0) {
      throw new Error(`Missing required column "${required}" in CSV header: ${header.join(',')}`);
    }
  }

  let accounts: ActiveAccount[] = DEFAULT_ACCOUNTS;
  if (accountsFile) {
    accounts = JSON.parse(await fs.readFile(accountsFile, 'utf8'));
  }

  const rows: GroundTruthRow[] = table.slice(1).map((r) => ({
    file: (r[idx('file')] ?? '').trim(),
    merchant: (r[idx('merchant')] ?? '').trim(),
    date: (r[idx('date')] ?? '').trim(),
    amountMinor: parseAmountToPaise(r[idx('amount')] ?? '', amountUnit),
    gstin: (r[idx('gstin')] ?? '').trim().toUpperCase(),
    accountCode: (r[idx('account_code')] ?? '').trim().toUpperCase(),
  }));

  const extractor = getExtractor();
  console.log(`Running extraction evaluation with provider/model: ${extractor.modelName}`);
  console.log(`Receipts: ${rows.length} | Directory: ${path.resolve(dir)}\n`);

  const totals = {
    count: 0,
    failed: 0,
    merchantOk: 0,
    dateOk: 0,
    amountOk: 0,
    gstinTotal: 0,
    gstinOk: 0,
    accountTotal: 0,
    accountOk: 0,
    totalMs: 0,
    inputTokens: 0,
    outputTokens: 0,
  };

  for (const row of rows) {
    const filePath = path.join(dir, row.file);
    const t0 = Date.now();
    try {
      const buf = await fs.readFile(filePath);
      const verified = verifyReceiptBuffer(buf);
      const res = await extractor.extractReceipt({
        buffer: buf,
        mimeType: verified.mimeType,
        filename: row.file,
        accounts,
        timezone: 'Asia/Kolkata',
      });
      const elapsedMs = Date.now() - t0;
      totals.count++;
      totals.totalMs += elapsedMs;
      const inTok = res.usage?.inputTokens ?? 0;
      const outTok = res.usage?.outputTokens ?? 0;
      totals.inputTokens += inTok;
      totals.outputTokens += outTok;

      const mOk = merchantsMatch(row.merchant, res.fields.merchant);
      const dOk = !row.date ? res.fields.expenseDate == null : res.fields.expenseDate === row.date;
      const aOk = row.amountMinor == null ? res.fields.amountMinor == null : res.fields.amountMinor === row.amountMinor;
      if (mOk) totals.merchantOk++;
      if (dOk) totals.dateOk++;
      if (aOk) totals.amountOk++;

      let gOk = true;
      if (row.gstin) {
        totals.gstinTotal++;
        gOk = (res.fields.supplierGstin ?? '').toUpperCase() === row.gstin;
        if (gOk) totals.gstinOk++;
      }

      let cOk = true;
      if (row.accountCode) {
        totals.accountTotal++;
        cOk = (res.suggestedAccount?.code ?? '').toUpperCase() === row.accountCode;
        if (cOk) totals.accountOk++;
      }

      const tokInfo = res.usage ? ` | tokens in=${inTok} out=${outTok}` : '';
      console.log(
        `[OK] ${row.file} (${elapsedMs} ms${tokInfo}) -> merchant:${mOk ? 'PASS' : 'MISS'} date:${dOk ? 'PASS' : 'MISS'} amount:${aOk ? 'PASS' : 'MISS'} gstin:${gOk ? 'PASS' : 'MISS'} account:${cOk ? 'PASS' : 'MISS'}`,
      );
    } catch (err) {
      const elapsedMs = Date.now() - t0;
      totals.count++;
      totals.failed++;
      totals.totalMs += elapsedMs;
      console.log(`[FAIL] ${row.file} (${elapsedMs} ms) -> ${(err as Error).message}`);
    }
  }

  const pct = (num: number, den: number) => (den === 0 ? 'n/a' : `${((num / den) * 100).toFixed(1)}% (${num}/${den})`);

  console.log('\n── Evaluation Summary ──────────────────────────────────────────');
  console.log(`Model               : ${extractor.modelName}`);
  console.log(`Receipts evaluated  : ${totals.count} (extraction failures: ${totals.failed})`);
  console.log(`Merchant accuracy   : ${pct(totals.merchantOk, totals.count)}`);
  console.log(`Date accuracy       : ${pct(totals.dateOk, totals.count)}`);
  console.log(`Amount accuracy     : ${pct(totals.amountOk, totals.count)}`);
  console.log(`GSTIN accuracy      : ${pct(totals.gstinOk, totals.gstinTotal)}`);
  console.log(`GL account accuracy : ${pct(totals.accountOk, totals.accountTotal)}`);
  console.log(`Average time/receipt: ${totals.count ? Math.round(totals.totalMs / totals.count) : 0} ms`);
  if (totals.inputTokens > 0 || totals.outputTokens > 0) {
    console.log(
      `Token usage         : total in=${totals.inputTokens}, out=${totals.outputTokens} (avg in=${Math.round(totals.inputTokens / totals.count)}, out=${Math.round(totals.outputTokens / totals.count)} per receipt)`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
