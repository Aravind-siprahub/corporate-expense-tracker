import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Camera, ShieldAlert, ShieldCheck, Sparkles, Trash2 } from 'lucide-react';
import { api, ApiError } from '../../../../_lib/api';
import { describeFlag, isHiddenFlag, type ExpenseDetail } from '../../../../_lib/expense';
import { ExpenseForm, LOW_CONFIDENCE_THRESHOLD, type ExpenseValues } from '../../../../_components/ExpenseForm';
import { ReceiptPreview } from '../../../../_components/ReceiptPreview';
import { ViolationList } from '../../../../_components/Violations';
import { DuplicateNotice } from '../../../../_components/Duplicates';
import { Loading, Notice, PageHeader, Panel, btnGhost, useMe } from '../../../../_components/Shell';

const FLAG_TEXT: Record<string, string> = {
  PROMPT_INJECTION: 'This receipt contained suspicious instructions. They were ignored and flagged.',
  INVALID_GSTIN: 'The GSTIN on the receipt failed the checksum check and was cleared. Please verify it.',
  TAX_MISMATCH: 'The tax figures on the receipt did not add up and were cleared.',
  FUTURE_DATE: 'The date read from the receipt was in the future and was cleared.',
  INVALID_AMOUNT: 'The amount read from the receipt was invalid and was cleared.',
  LOW_CONFIDENCE: 'Parts of this receipt were unclear.',
};

/** What the AI left behind on the expense: its own reading, kept separate from what the employee confirms. */
interface AiSnapshot {
  suggestedAccount?: { code: string; reason: string; confidence: number } | null;
  flags?: string[];
}

/**
 * The confirmation step for an expense the AI filled in from a receipt: the receipt beside the fields, uncertain
 * fields marked, the company rules shown live, and nothing is sent for approval until the employee confirms.
 */
export default function ConfirmExpensePage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const q = useQuery({ queryKey: ['expense', id], queryFn: () => api<ExpenseDetail>('GET', `/corp/expenses/${id}`), retry: false });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['expense', id] });
    qc.invalidateQueries({ queryKey: ['expenses'] });
    qc.invalidateQueries({ queryKey: ['approvals'] });
  };

  // Save the employee's edits; when `submit` is true, then send it for approval (which runs the company rules).
  const save = useMutation({
    mutationFn: async (v: { values: ExpenseValues; submit: boolean }) => {
      await api('PATCH', `/corp/expenses/${id}`, v.values);
      if (v.submit) await api('POST', `/corp/expenses/${id}/submit`);
      return v.submit;
    },
    onSuccess: (submitted) => {
      refresh();
      if (submitted) navigate(`/expenses/${id}`, { replace: true });
    },
    // The edits may have been saved even when submitting was refused, so show the fresh rule check.
    onError: refresh,
  });
  const discard = useMutation({
    mutationFn: () => api('DELETE', `/corp/expenses/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['expenses'] });
      navigate('/expenses', { replace: true });
    },
  });

  if (q.isLoading) return <Loading />;
  const e = q.data;
  if (q.error || !e) {
    return (
      <>
        <PageHeader title="Confirm expense" />
        <Notice error={q.error} />
        <Link to="/expenses" className={btnGhost}>
          Back to expenses
        </Link>
      </>
    );
  }
  const mine = e.submitter.id === me.data?.organization?.memberId;
  // Only the owner confirms, and only while it is unconfirmed: otherwise this is just the normal page.
  if (!mine || e.status !== 'NEEDS_CONFIRMATION') return <Navigate to={`/expenses/${e.id}`} replace />;

  const ai = (e.aiExtractedJson ?? {}) as AiSnapshot;
  const flags = ai.flags ?? [];
  const conf = e.fieldConfidence ?? {};
  const lowCount = ['merchant', 'expenseDate', 'amountMinor', 'supplierGstin', 'invoiceNumber'].filter(
    (k) => conf[k] !== undefined && conf[k] < LOW_CONFIDENCE_THRESHOLD,
  ).length;
  const receipt = e.receipts?.[0];
  const placeholderPurpose = e.businessPurpose.startsWith('Receipt from ');
  const violationError = save.error instanceof ApiError ? save.error.data?.details?.violations : undefined;

  return (
    <>
      <PageHeader
        title="Confirm your expense"
        subtitle="We read this from your receipt. Check it against the image, fix anything wrong, then confirm."
      />
      <div className="grid gap-5 lg:grid-cols-5">
        <div className="lg:col-span-2">
          <div className="lg:sticky lg:top-6">
            <Panel title="Your receipt" icon={Camera} tone="slate">
              {receipt ? <ReceiptPreview receiptId={receipt.id} mimeType={receipt.mimeType} /> : <p className="text-sm text-slate-500">No receipt attached.</p>}
              {e.aiConfidence != null && (
                <p className="mt-3 text-xs text-slate-500">AI confidence: {Math.round(e.aiConfidence * 100)}%</p>
              )}
            </Panel>
          </div>
        </div>

        <div className="space-y-4 lg:col-span-3">
          {flags.filter((f) => !isHiddenFlag(f)).map((f) => (
            <div key={f} className={`flex items-start gap-2.5 rounded-xl border p-3 text-sm ${f === 'PROMPT_INJECTION' ? 'border-rose-300 bg-rose-50 text-rose-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
              <ShieldAlert size={16} className="mt-0.5 shrink-0" />
              <span>{describeFlag(f, flags, FLAG_TEXT, 'Please review this carefully.')}</span>
            </div>
          ))}
          {lowCount > 0 && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-sm text-amber-900">
              <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-700" />
              <span>
                {lowCount} {lowCount === 1 ? 'field is' : 'fields are'} marked <strong>Check</strong>. The AI was not sure about {lowCount === 1 ? 'it' : 'them'}.
              </span>
            </div>
          )}

          <Panel title="Review the details" icon={Sparkles} tone="purple">
            {violationError && (
              <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-4">
                <p className="mb-2 text-sm font-medium text-rose-800">This could not be submitted yet. Fix it below and confirm again.</p>
                <ViolationList items={violationError} />
              </div>
            )}
            <ExpenseForm
              key={`${e.id}-${e.updatedAt}`}
              initial={e}
              fieldConfidence={e.fieldConfidence}
              suggestedAccountNote={
                ai.suggestedAccount ? `Suggested from the receipt: ${ai.suggestedAccount.code}. ${ai.suggestedAccount.reason}` : null
              }
              hints={{
                purpose: placeholderPurpose ? 'A receipt does not say why you spent the money. Please write the business purpose.' : undefined,
                paidBy: 'This is not on most receipts. Please check how you paid.',
              }}
              allowDraft
              submitLabel="Confirm and submit for approval"
              secondaryLabel="Save changes"
              busy={save.isPending}
              error={violationError ? null : save.error}
              onSave={(values, submit) => save.mutate({ values, submit })}
              onCancel={() => navigate(`/expenses/${e.id}`)}
            />
            <div className="mt-4 border-t border-slate-100 pt-4">
              <Notice error={discard.error} />
              <button
                type="button"
                className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-rose-700"
                disabled={discard.isPending}
                onClick={() => window.confirm('Discard this expense? The receipt stays saved, and you can start again from it.') && discard.mutate()}
              >
                <Trash2 size={15} /> Discard this expense
              </button>
            </div>
          </Panel>

          <DuplicateNotice d={e.duplicates} />

          <Panel title="Company rules" icon={ShieldCheck} tone="teal">
            {e.policyCheck.violations.length === 0 ? (
              <p className="text-sm text-emerald-700">No company rule is broken right now.</p>
            ) : (
              <>
                <p className="mb-3 text-xs text-slate-500">A preview: the rules are checked again when you confirm.</p>
                <ViolationList items={e.policyCheck.violations} />
              </>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
