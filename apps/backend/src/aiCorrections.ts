// Measures how much an employee had to fix when confirming an expense that the AI filled in. Plain functions.
// The AI's own values are never overwritten (they stay in Expense.aiExtractedJson); this records the difference.

export const COMPARED_FIELDS = [
  'merchant',
  'expenseDate',
  'amountMinor',
  'supplierGstin',
  'invoiceNumber',
  'taxCgstMinor',
  'taxSgstMinor',
  'taxIgstMinor',
  'taxTotalMinor',
] as const;
export type ComparedField = (typeof COMPARED_FIELDS)[number];

export interface FinalValues {
  merchant: string;
  expenseDate: string; // YYYY-MM-DD
  amountMinor: number;
  supplierGstin: string | null;
  invoiceNumber: string | null;
  taxCgstMinor: number | null;
  taxSgstMinor: number | null;
  taxIgstMinor: number | null;
  taxTotalMinor: number | null;
  /** Code of the account the employee ended up with (null if none). */
  accountCode: string | null;
}

export interface Corrections {
  /** Fields the AI read, listed with what it read and what the employee confirmed. */
  compared: ComparedField[];
  corrected: { field: ComparedField; ai: unknown; final: unknown }[];
  account: { suggested: string | null; final: string | null; accepted: boolean | null };
}

const norm = (v: unknown): string | number | null => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number') return v;
  const t = String(v).trim();
  return t === '' ? null : t.toUpperCase();
};

/**
 * Compares what the AI read with what the employee confirmed. Only fields the AI actually filled in count as
 * "compared"; a field it left empty that the employee had to fill in counts as corrected.
 * Returns null when the expense was not created from an AI reading.
 */
export function computeCorrections(aiExtracted: unknown, final: FinalValues): Corrections | null {
  if (!aiExtracted || typeof aiExtracted !== 'object') return null;
  const ai = aiExtracted as { source?: string; fields?: Record<string, unknown>; suggestedAccount?: { code?: string } | null };
  // A typed message is not a receipt reading, so it is left out of the receipt-accuracy numbers.
  if (ai.source === 'text') return null;
  const fields = ai.fields;
  if (!fields || typeof fields !== 'object') return null;

  const compared: ComparedField[] = [];
  const corrected: Corrections['corrected'] = [];
  for (const f of COMPARED_FIELDS) {
    const a = norm(fields[f]);
    const b = norm(final[f]);
    if (a === null && b === null) continue; // nothing on either side
    compared.push(f);
    if (a !== b) corrected.push({ field: f, ai: fields[f] ?? null, final: final[f] ?? null });
  }
  const suggested = ai.suggestedAccount?.code ?? null;
  return {
    compared,
    corrected,
    account: { suggested, final: final.accountCode, accepted: suggested ? suggested === final.accountCode : null },
  };
}

export interface AccuracySummary {
  confirmed: number;
  /** Expenses confirmed without changing anything the AI read. */
  untouched: number;
  perField: Record<string, { compared: number; unchanged: number; pct: number | null }>;
  account: { suggested: number; accepted: number; pct: number | null };
}

/** Rolls many stored corrections up into the numbers the POC acceptance criteria use. */
export function summariseCorrections(all: Corrections[]): AccuracySummary {
  const perField: AccuracySummary['perField'] = {};
  for (const f of COMPARED_FIELDS) perField[f] = { compared: 0, unchanged: 0, pct: null };
  let untouched = 0;
  let suggested = 0;
  let accepted = 0;
  for (const c of all) {
    if (c.corrected.length === 0 && c.account.accepted !== false) untouched++;
    const wrong = new Set(c.corrected.map((x) => x.field));
    for (const f of c.compared) {
      perField[f].compared++;
      if (!wrong.has(f)) perField[f].unchanged++;
    }
    if (c.account.suggested) {
      suggested++;
      if (c.account.accepted) accepted++;
    }
  }
  for (const f of COMPARED_FIELDS) {
    const p = perField[f];
    p.pct = p.compared ? Math.round((p.unchanged / p.compared) * 1000) / 10 : null;
  }
  return {
    confirmed: all.length,
    untouched,
    perField,
    account: { suggested, accepted, pct: suggested ? Math.round((accepted / suggested) * 1000) / 10 : null },
  };
}
