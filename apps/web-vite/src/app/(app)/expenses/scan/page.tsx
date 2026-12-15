import { useState, type ChangeEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Camera, FileUp, Loader2, RefreshCw, ShieldAlert, Sparkles } from 'lucide-react';
import { api, apiUpload, ApiError } from '../../../_lib/api';
import { describeFlag, isHiddenFlag, type ExpenseRow } from '../../../_lib/expense';
import { ExpenseForm, LOW_CONFIDENCE_THRESHOLD, type ExpenseValues } from '../../../_components/ExpenseForm';
import { ReceiptPreview } from '../../../_components/ReceiptPreview';
import { Notice, PageHeader, Panel, btn, btnGhost, useMe } from '../../../_components/Shell';

interface UploadReceiptResponse {
  id: string;
  status: 'PENDING' | 'DONE' | 'FAILED';
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  pageCount: number;
  message?: string;
}

interface ExtractionResponse {
  id: string;
  status: 'PENDING' | 'DONE' | 'FAILED';
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  pageCount: number;
  expenseId: string | null;
  model: string | null;
  fields: {
    merchant: string | null;
    expenseDate: string | null;
    amountMinor: number | null;
    currency: string;
    supplierGstin: string | null;
    invoiceNumber: string | null;
    taxCgstMinor: number | null;
    taxSgstMinor: number | null;
    taxIgstMinor: number | null;
    taxTotalMinor: number | null;
    paymentMethod?: string | null;
  } | null;
  fieldConfidence: Record<string, number> | null;
  overallConfidence: number | null;
  suggestedAccount: {
    id: string;
    code: string;
    name: string;
    reason: string;
    confidence: number;
  } | null;
  flags: string[];
  message: string | null;
}

const FLAG_MESSAGES: Record<string, string> = {
  PROMPT_INJECTION: 'Suspicious instructions inside this receipt were ignored and flagged.',
  INVALID_GSTIN: 'The GSTIN on the receipt failed the checksum check and was cleared. Please verify it.',
  TAX_MISMATCH: 'The tax breakdown on the receipt did not add up and was cleared. Please enter the tax figures if applicable.',
  FUTURE_DATE: 'The date read from the receipt was in the future and was cleared. Please pick the right date.',
  INVALID_AMOUNT: 'The amount read from the receipt was invalid and was cleared.',
  LOW_CONFIDENCE: 'Parts of this receipt were unclear. Please verify the highlighted fields.',
};

export default function ScanReceiptPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const isManager = useMe().data?.organization?.role === 'MANAGER';
  const [extraction, setExtraction] = useState<ExtractionResponse | null>(null);
  const [uploadError, setUploadError] = useState<unknown>(null);
  const [busyStage, setBusyStage] = useState<'idle' | 'uploading' | 'extracting'>('idle');
  const openExpense = (expense: ExpenseRow) => {
    void qc.invalidateQueries({ queryKey: ['expenses'] });
    if (expense.status === 'APPROVED') {
      void qc.invalidateQueries({ queryKey: ['reimbursements'] });
      void qc.invalidateQueries({ queryKey: ['reports'] });
    }
    navigate(`/expenses/${expense.id}${expense.status === 'NEEDS_CONFIRMATION' ? '/confirm' : ''}`, { replace: true });
  };

  const handleFile = async (file: File) => {
    setUploadError(null);
    setBusyStage('uploading');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const uploaded = await apiUpload<UploadReceiptResponse>('/corp/receipts', fd);
      setBusyStage('extracting');
      const ext = await api<ExtractionResponse>('GET', `/corp/receipts/${uploaded.id}/extraction`);
      // A readable receipt can be saved immediately. Missing details can be entered below.
      const f = ext.fields;
      if (ext.status === 'DONE' && f?.amountMinor && f.merchant && f.expenseDate && (f.paymentMethod || isManager)) {
        try {
          const created = await api<ExpenseRow>('POST', '/corp/expenses/from-receipt', { receiptId: ext.id });
          openExpense(created);
          return;
        } catch (error) {
          if (!(error instanceof ApiError) || error.status !== 400) throw error;
        }
      }
      setExtraction(ext);
    } catch (err) {
      setUploadError(err);
    } finally {
      setBusyStage('idle');
    }
  };

  const onFilePick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void handleFile(file);
  };

  const rerun = useMutation({
    mutationFn: async (receiptId: string) => {
      await api('POST', `/corp/receipts/${receiptId}/extract`);
      return api<ExtractionResponse>('GET', `/corp/receipts/${receiptId}/extraction`);
    },
    onSuccess: (ext) => setExtraction(ext),
  });

  const saveFromReceipt = useMutation({
    mutationFn: (v: ExpenseValues) =>
      api<ExpenseRow>('POST', '/corp/expenses/from-receipt', {
        receiptId: extraction!.id,
        ...v,
      }),
    onSuccess: openExpense,
  });

  const initialExpense: Partial<ExpenseRow> | undefined = extraction
    ? {
        merchant: extraction.fields?.merchant ?? '',
        expenseDate: extraction.fields?.expenseDate ?? '',
        amountMinor: extraction.fields?.amountMinor ?? undefined,
        paymentMethod: extraction.fields?.paymentMethod ?? 'OTHER',
        glAccountId: extraction.suggestedAccount?.id ?? null,
        businessPurpose: extraction.fields?.merchant ? `Receipt from ${extraction.fields.merchant}` : '',
        supplierGstin: extraction.fields?.supplierGstin ?? null,
        invoiceNumber: extraction.fields?.invoiceNumber ?? null,
        taxCgstMinor: extraction.fields?.taxCgstMinor ?? null,
        taxSgstMinor: extraction.fields?.taxSgstMinor ?? null,
        taxIgstMinor: extraction.fields?.taxIgstMinor ?? null,
        taxTotalMinor: extraction.fields?.taxTotalMinor ?? null,
      }
    : undefined;

  const hasLowConfidence =
    extraction?.fieldConfidence != null &&
    (['merchant', 'expenseDate', 'amountMinor'] as const).some(
      (k) => (extraction.fieldConfidence?.[k] ?? 1) < LOW_CONFIDENCE_THRESHOLD,
    );

  const failedOrUnreadable =
    extraction != null &&
    (extraction.status === 'FAILED' ||
      (!extraction.fields?.merchant && !extraction.fields?.amountMinor));

  return (
    <>
      <PageHeader
        title="Scan receipt"
        subtitle="Upload a receipt photo or PDF to prefill your expense"
        action={
          extraction ? (
            <button
              type="button"
              className={btnGhost}
              onClick={() => {
                setExtraction(null);
                setUploadError(null);
              }}
            >
              Upload another receipt
            </button>
          ) : undefined
        }
      />

      {!extraction ? (
        <Panel title="Upload receipt" icon={Camera} tone="purple" className="max-w-xl">
          <Notice error={uploadError} />
          {busyStage !== 'idle' ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Loader2 size={32} className="mb-3 animate-spin text-primary-600" />
              <div className="text-sm font-semibold text-slate-800">
                {busyStage === 'uploading' ? 'Uploading receipt…' : 'Reading receipt details with AI…'}
              </div>
              <p className="mt-1 text-xs text-slate-500">This usually takes a few seconds.</p>
            </div>
          ) : (
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-6 py-12 text-center transition hover:border-primary-400 hover:bg-primary-50/40">
              <FileUp size={34} className="mb-3 text-primary-600" />
              <span className="text-sm font-semibold text-slate-800">
                Choose a receipt image or PDF
              </span>
              <span className="mt-1 text-xs text-slate-500">
                JPEG, PNG, WebP or PDF (up to 10 MB, max 5 pages)
              </span>
              <span className={`${btn} mt-4`}>Select file</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                className="sr-only"
                onChange={onFilePick}
                aria-label="Receipt file"
              />
            </label>
          )}
        </Panel>
      ) : (
        <div className="grid gap-6 lg:grid-cols-5">
          <div className="space-y-4 lg:col-span-2">
            <Panel
              title="Attached receipt"
              icon={Camera}
              tone="slate"
              action={
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary-700 hover:text-primary-800 disabled:opacity-50"
                  disabled={rerun.isPending}
                  onClick={() => rerun.mutate(extraction.id)}
                >
                  <RefreshCw size={13} className={rerun.isPending ? 'animate-spin' : ''} />
                  Re-read
                </button>
              }
            >
              <ReceiptPreview receiptId={extraction.id} mimeType={extraction.mimeType} />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span>
                  {extraction.mimeType} · {(extraction.sizeBytes / 1024).toFixed(1)} KB
                </span>
                {extraction.overallConfidence != null && extraction.status === 'DONE' && (
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-slate-700">
                    AI confidence: {Math.round(extraction.overallConfidence * 100)}%
                  </span>
                )}
              </div>
            </Panel>
          </div>

          <div className="space-y-4 lg:col-span-3">
            {failedOrUnreadable && (
              <div
                role="alert"
                className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
              >
                <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-700" />
                <div>
                  <div className="font-semibold">Could not read this receipt, please fill it in</div>
                  <p className="mt-0.5 text-xs text-amber-800">
                    {extraction.message ??
                      (extraction.flags?.includes('UNREADABLE')
                        ? 'This photo is too blurry or dark to read. Your receipt is saved. Upload a clearer photo, or enter the details below by hand.'
                        : 'Your receipt is attached and saved. Please enter the details below by hand.')}
                  </p>
                </div>
              </div>
            )}

            {!failedOrUnreadable && hasLowConfidence && (
              <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-900">
                <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-700" />
                <span>
                  Fields marked with <strong>Check</strong> had lower confidence. Please double-check them against the receipt image before saving.
                </span>
              </div>
            )}

            {extraction.flags.length > 0 && (
              <div className="space-y-2">
                {extraction.flags.filter((flag) => !isHiddenFlag(flag)).map((flag) => (
                  <div
                    key={flag}
                    className={`flex items-start gap-2.5 rounded-xl border p-3 text-xs ${
                      flag === 'PROMPT_INJECTION'
                        ? 'border-rose-300 bg-rose-50 text-rose-900'
                        : 'border-amber-200 bg-amber-50 text-amber-900'
                    }`}
                  >
                    <ShieldAlert size={16} className="mt-0.5 shrink-0" />
                    <div>
                      <span className="font-mono font-semibold">{flag}</span>:{' '}
                      {describeFlag(flag, extraction.flags, FLAG_MESSAGES, 'Please review this field carefully.')}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <Panel
              title="Review extracted details"
              icon={Sparkles}
              tone="purple"
            >
              <p className="mb-4 text-xs text-slate-500">
                Next you will confirm the details. Nothing is sent for approval until you do.
              </p>
              <ExpenseForm
                key={`${extraction.id}-${extraction.status}-${extraction.overallConfidence ?? 'na'}`}
                initial={initialExpense}
                fieldConfidence={extraction.fieldConfidence}
                suggestedAccountNote={
                  extraction.suggestedAccount
                    ? `Suggested account: ${extraction.suggestedAccount.code} ${extraction.suggestedAccount.name} — ${extraction.suggestedAccount.reason} (${Math.round(extraction.suggestedAccount.confidence * 100)}%)`
                    : null
                }
                allowDraft={false}
                submitLabel={isManager ? 'Save receipt' : 'Save for confirmation'}
                busy={saveFromReceipt.isPending}
                error={saveFromReceipt.error ?? rerun.error}
                onSave={(values) => saveFromReceipt.mutate(values)}
                onCancel={() => navigate('/expenses')}
              />
            </Panel>
          </div>
        </div>
      )}
    </>
  );
}
