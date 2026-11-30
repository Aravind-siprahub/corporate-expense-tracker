import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History, Pencil, Receipt, Send, ShieldCheck, Trash2, Undo2 } from 'lucide-react';
import { api, ApiError } from '../../../_lib/api';
import { dayLabel, inr } from '../../../_lib/format';
import {
  ACTION_LABEL,
  EDITABLE,
  PAYMENT_LABEL,
  STATUS_LABEL,
  badgeClass,
  type ExpenseDetail,
} from '../../../_lib/expense';
import { ViolationList } from '../../../_components/Violations';
import { Loading, Notice, PageHeader, Panel, btn, btnGhost, useMe } from '../../../_components/Shell';

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <>
    <dt className="text-slate-500">{label}</dt>
    <dd className="col-span-2 text-slate-800">{children}</dd>
  </>
);

export default function ExpenseDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const q = useQuery({ queryKey: ['expense', id], queryFn: () => api<ExpenseDetail>('GET', `/corp/expenses/${id}`), retry: false });
  const done = () => {
    qc.invalidateQueries({ queryKey: ['expense', id] });
    qc.invalidateQueries({ queryKey: ['expenses'] });
  };
  const submit = useMutation({ mutationFn: () => api('POST', `/corp/expenses/${id}/submit`), onSuccess: done });
  const withdraw = useMutation({ mutationFn: () => api('POST', `/corp/expenses/${id}/withdraw`), onSuccess: done });
  const remove = useMutation({
    mutationFn: () => api('DELETE', `/corp/expenses/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['expenses'] });
      navigate('/expenses', { replace: true });
    },
  });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) {
    return (
      <>
        <PageHeader title="Expense" />
        <Notice error={q.error} />
        <Link to="/expenses" className={btnGhost}>
          Back to expenses
        </Link>
      </>
    );
  }
  const e = q.data;
  const mine = e.submitter.id === me.data?.organization?.memberId;
  const hasTax = e.taxTotalMinor != null || e.taxCgstMinor != null || e.taxSgstMinor != null || e.taxIgstMinor != null;

  return (
    <>
      <PageHeader
        title={e.merchant}
        subtitle={`${dayLabel(e.expenseDate)}${mine ? '' : ` · submitted by ${e.submitter.name}`}`}
        action={<span className={badgeClass(e.status)}>{STATUS_LABEL[e.status]}</span>}
      />
      <Notice error={submit.error ?? withdraw.error ?? remove.error} />
      {submit.error instanceof ApiError && submit.error.data?.details?.violations && (
        <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-4">
          <ViolationList items={submit.error.data.details.violations} />
        </div>
      )}

      {mine && (
        <div className="mb-5 flex flex-wrap gap-3">
          {(e.status === 'DRAFT' || e.status === 'NEEDS_CLARIFICATION') && (
            <button className={btn} disabled={submit.isPending} onClick={() => submit.mutate()}>
              <Send size={16} /> Submit for approval
            </button>
          )}
          {EDITABLE.includes(e.status) && (
            <Link to={`/expenses/${e.id}/edit`} className={btnGhost}>
              <Pencil size={16} /> Edit
            </Link>
          )}
          {e.status !== 'DRAFT' && EDITABLE.includes(e.status) && (
            <button
              className={btnGhost}
              disabled={withdraw.isPending}
              onClick={() => window.confirm('Withdraw this expense? It will no longer be reviewed.') && withdraw.mutate()}
            >
              <Undo2 size={16} /> Withdraw
            </button>
          )}
          {e.status === 'DRAFT' && (
            <button
              className={btnGhost}
              disabled={remove.isPending}
              onClick={() => window.confirm('Delete this draft? This cannot be undone.') && remove.mutate()}
            >
              <Trash2 size={16} /> Delete draft
            </button>
          )}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-5">
        <Panel title="Details" icon={Receipt} tone="purple" className="lg:col-span-3">
          <dl className="grid grid-cols-3 gap-y-2.5 text-sm">
            <Row label="Amount">
              <span className="text-lg font-bold">{inr(e.amountMinor)}</span>
            </Row>
            <Row label="Paid by">{PAYMENT_LABEL[e.paymentMethod] ?? e.paymentMethod}</Row>
            {e.glAccount && (
              <Row label="Account">
                <span className="mr-1 font-mono text-xs text-slate-500">{e.glAccount.code}</span>
                {e.glAccount.name}
              </Row>
            )}
            <Row label="Purpose">{e.businessPurpose}</Row>
            {e.projectRef && <Row label="Project">{e.projectRef}</Row>}
            {e.supplierGstin && <Row label="Supplier GSTIN"><span className="font-mono">{e.supplierGstin}</span></Row>}
            {e.invoiceNumber && <Row label="Invoice no.">{e.invoiceNumber}</Row>}
            {hasTax && (
              <Row label="Tax">
                {[
                  e.taxCgstMinor != null && `CGST ${inr(e.taxCgstMinor)}`,
                  e.taxSgstMinor != null && `SGST ${inr(e.taxSgstMinor)}`,
                  e.taxIgstMinor != null && `IGST ${inr(e.taxIgstMinor)}`,
                  e.taxTotalMinor != null && `Total ${inr(e.taxTotalMinor)}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Row>
            )}
            <Row label="Submitted by">{e.submitter.name}</Row>
            <Row label="Source">{e.sourceChannel === 'APP' ? 'App' : e.sourceChannel}</Row>
          </dl>
        </Panel>

        <Panel title="Company rules" icon={ShieldCheck} tone="teal" className="lg:col-span-5">
          {e.policyCheck.violations.length === 0 ? (
            <p className="text-sm text-emerald-700">{e.policyCheck.preview ? 'No company rule is broken right now.' : 'No company rule was broken when this was submitted.'}</p>
          ) : (
            <>
              <p className="mb-3 text-xs text-slate-500">
                {e.policyCheck.preview ? 'A preview: the rules are checked again when you submit.' : 'Checked when this was submitted, against the rule versions shown.'}
              </p>
              <ViolationList items={e.policyCheck.violations} />
            </>
          )}
        </Panel>

        <Panel title="History" icon={History} tone="slate" className="lg:col-span-2">
          <ol className="space-y-3">
            {e.timeline.map((t, i) => (
              <li key={i} className="text-sm">
                <div className="font-medium text-slate-800">{ACTION_LABEL[t.action] ?? t.action}</div>
                <div className="text-xs text-slate-500">
                  {t.actor} · {new Date(t.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                </div>
              </li>
            ))}
          </ol>
        </Panel>
      </div>
    </>
  );
}
