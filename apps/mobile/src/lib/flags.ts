/** Flags that only carry a value for another flag's message, so they are not shown on their own. */
export const isHiddenFlag = (f: string) => f.startsWith('PRINTED_GSTIN:') || f.startsWith('EXPECTED_TOTAL:');

const rupees = (paise: number) => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The message for one flag. Adds what the receipt printed (GSTIN) or what the total should have been, when the reader gave it. */
export function describeFlag(flag: string, flags: string[], table: Record<string, string>, fallback: string): string {
  if (flag === 'INVALID_GSTIN') {
    const printed = flags.find((x) => x.startsWith('PRINTED_GSTIN:'))?.slice('PRINTED_GSTIN:'.length);
    const base = table[flag] ?? fallback;
    return printed
      ? `The GSTIN printed on the receipt, ${printed}, does not pass the official GSTIN check, so the field was left empty. If the receipt shows a different number, type it in. Otherwise leave it empty, or ask the shop for a corrected bill.`
      : base;
  }
  if (flag === 'TOTAL_MISMATCH') {
    const expected = Number(flags.find((x) => x.startsWith('EXPECTED_TOTAL:'))?.slice('EXPECTED_TOTAL:'.length));
    return Number.isFinite(expected)
      ? `The total on the receipt does not match its items plus tax (${rupees(expected)}). Please check the amount against the receipt.`
      : 'The total on the receipt does not match its items plus tax. Please check the amount against the receipt.';
  }
  return table[flag] ?? fallback;
}
