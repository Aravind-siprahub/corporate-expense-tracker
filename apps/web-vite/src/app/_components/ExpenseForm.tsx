import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../_lib/api';
import { formatAmountInput, toPaise, toRupeesText, today } from '../_lib/format';
import { PAYMENT_LABEL, toMinorOptional, type ExpenseRow } from '../_lib/expense';
import { Label, Notice, btn, btnGhost, input } from './ui';

export interface ExpenseValues {
  merchant: string;
  expenseDate: string;
  amountMinor: number;
  paymentMethod: string;
  glAccountId: string | null;
  businessPurpose: string;
  projectRef: string | null;
  supplierGstin: string | null;
  invoiceNumber: string | null;
  taxCgstMinor: number | null;
  taxSgstMinor: number | null;
  taxIgstMinor: number | null;
  taxTotalMinor: number | null;
}

const blankToNull = (v: string) => v.trim() || null;
const taxText = (v: number | null | undefined) => (v == null ? '' : toRupeesText(v));

/** Shared by "Add expense" and "Edit". onSave(values, submit) gets submit=true for "Submit for approval". */
export function ExpenseForm({
  initial,
  busy,
  error,
  allowDraft = true,
  submitLabel = 'Submit for approval',
  onSave,
  onCancel,
}: {
  initial?: ExpenseRow;
  busy: boolean;
  error: unknown;
  allowDraft?: boolean;
  submitLabel?: string;
  onSave: (v: ExpenseValues, submit: boolean) => void;
  onCancel: () => void;
}) {
  const [merchant, setMerchant] = useState(initial?.merchant ?? '');
  const [date, setDate] = useState(initial?.expenseDate ?? today());
  const [amount, setAmount] = useState(initial ? toRupeesText(initial.amountMinor) : '');
  const [method, setMethod] = useState(initial?.paymentMethod ?? 'UPI');
  const [accountId, setAccountId] = useState(initial?.glAccountId ?? '');
  const accounts = useQuery({
    queryKey: ['accounts', 'active'],
    queryFn: () => api<{ id: string; code: string; name: string }[]>('GET', '/corp/accounts?active=true'),
  });
  const [purpose, setPurpose] = useState(initial?.businessPurpose ?? '');
  const [project, setProject] = useState(initial?.projectRef ?? '');
  const [gstin, setGstin] = useState(initial?.supplierGstin ?? '');
  const [invoice, setInvoice] = useState(initial?.invoiceNumber ?? '');
  const [cgst, setCgst] = useState(taxText(initial?.taxCgstMinor));
  const [sgst, setSgst] = useState(taxText(initial?.taxSgstMinor));
  const [igst, setIgst] = useState(taxText(initial?.taxIgstMinor));
  const [total, setTotal] = useState(taxText(initial?.taxTotalMinor));
  const [localError, setLocalError] = useState<string | null>(null);
  const hasGst = !!(initial && (initial.supplierGstin || initial.invoiceNumber || initial.taxTotalMinor != null));

  const build = (): ExpenseValues | null => {
    const paise = toPaise(amount);
    if (paise == null) {
      setLocalError('Enter an amount greater than zero.');
      return null;
    }
    const tax = [cgst, sgst, igst, total].map(toMinorOptional);
    if (tax.some((t) => t === undefined)) {
      setLocalError('Tax amounts must be numbers, zero or more.');
      return null;
    }
    setLocalError(null);
    return {
      merchant: merchant.trim(),
      expenseDate: date,
      amountMinor: paise,
      paymentMethod: method,
      glAccountId: accountId || null,
      businessPurpose: purpose.trim(),
      projectRef: blankToNull(project),
      supplierGstin: blankToNull(gstin)?.toUpperCase() ?? null,
      invoiceNumber: blankToNull(invoice),
      taxCgstMinor: tax[0] as number | null,
      taxSgstMinor: tax[1] as number | null,
      taxIgstMinor: tax[2] as number | null,
      taxTotalMinor: tax[3] as number | null,
    };
  };

  const save = (submit: boolean) => (e?: FormEvent) => {
    e?.preventDefault();
    const v = build();
    if (v) onSave(v, submit);
  };

  const money = (value: string, set: (v: string) => void, label: string) => (
    <div>
      <Label>{label}</Label>
      <input
        className={input}
        inputMode="decimal"
        placeholder="0"
        value={value}
        onChange={(e) => set(formatAmountInput(e.target.value))}
        aria-label={label}
      />
    </div>
  );

  return (
    <form className="space-y-4" onSubmit={save(true)}>
      <Notice error={localError ? new Error(localError) : error} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Label>Merchant</Label>
          <input className={input} value={merchant} onChange={(e) => setMerchant(e.target.value)} required minLength={2} maxLength={120} placeholder="e.g. Taxi Co" />
        </div>
        <div>
          <Label>Amount (₹)</Label>
          <input className={input} inputMode="decimal" value={amount} onChange={(e) => setAmount(formatAmountInput(e.target.value))} required placeholder="0" aria-label="Amount in rupees" />
        </div>
        <div>
          <Label>Date</Label>
          <input className={input} type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} required />
        </div>
        <div>
          <Label>Paid by</Label>
          <select className={input} value={method} onChange={(e) => setMethod(e.target.value)}>
            {Object.entries(PAYMENT_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
        {((accounts.data?.length ?? 0) > 0 || initial?.glAccountId) && (
          <div className="sm:col-span-2">
            <Label>Account (optional)</Label>
            <select className={input} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Not chosen</option>
              {initial?.glAccount && !accounts.data?.some((a) => a.id === initial.glAccount!.id) && (
                <option value={initial.glAccount.id}>
                  {initial.glAccount.code} {initial.glAccount.name} (inactive)
                </option>
              )}
              {(accounts.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div>
          <Label>Project or client (optional)</Label>
          <input className={input} value={project} onChange={(e) => setProject(e.target.value)} maxLength={80} />
        </div>
        <div className="sm:col-span-2">
          <Label>Business purpose</Label>
          <textarea className={input} rows={2} value={purpose} onChange={(e) => setPurpose(e.target.value)} required minLength={3} maxLength={300} placeholder="e.g. Client meeting at Pune office" />
        </div>
      </div>

      <details className="rounded-xl border border-slate-200 p-4" open={hasGst}>
        <summary className="cursor-pointer text-sm font-medium text-slate-700">GST details (optional)</summary>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <Label>Supplier GSTIN</Label>
            <input className={`${input} font-mono uppercase`} value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} maxLength={15} placeholder="15 characters" />
          </div>
          <div>
            <Label>Invoice number</Label>
            <input className={input} value={invoice} onChange={(e) => setInvoice(e.target.value)} maxLength={60} />
          </div>
          {money(cgst, setCgst, 'CGST (₹)')}
          {money(sgst, setSgst, 'SGST (₹)')}
          {money(igst, setIgst, 'IGST (₹)')}
          {money(total, setTotal, 'Total tax (₹)')}
        </div>
        <p className="mt-3 text-xs text-slate-500">Use CGST and SGST for same-state purchases, or IGST for other-state purchases.</p>
      </details>

      <div className="flex flex-wrap gap-3 pt-1">
        <button className={btn} disabled={busy}>
          {busy ? 'Saving…' : submitLabel}
        </button>
        {allowDraft && (
          <button type="button" className={btnGhost} disabled={busy} onClick={save(false)}>
            Save as draft
          </button>
        )}
        <button type="button" className={btnGhost} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
