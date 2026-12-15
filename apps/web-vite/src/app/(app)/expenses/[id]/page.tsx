import { Link, useNavigate, useParams } from 'react-router-dom';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, CheckCircle2, CircleHelp, Gavel, History, Paperclip, Pencil, Receipt, Send, ShieldCheck, Trash2, Undo2, XCircle } from 'lucide-react';
import { api, ApiError } from '../../../_lib/api';
import { dayLabel, inr } from '../../../_lib/format';
import {
  ACTION_LABEL,
  EDITABLE,
  PAYMENT_LABEL,
  STATUS_LABEL,
  badgeClass,
  timelineNote,
  type ExpenseDetail,
  type ExpenseStatus,
} from '../../../_lib/expense';
import { ViolationList } from '../../../_components/Violations';
import { DuplicateNotice } from '../../../_components/Duplicates';
import { ReceiptPreview } from '../../../_components/ReceiptPreview';
import { Loading, Notice, PageHeader, Panel, btn, btnGhost, input, useMe } from '../../../_components/Shell';

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <>
    <dt className="text-slate-500">{label}</dt>
    <dd className="col-span-2 text-slate-800">{children}</dd>
  </>
);

const DECISION_TEXT = { APPROVED: 'Approved', REJECTED: 'Rejected', NEEDS_CLARIFICATION: 'Question asked' } as const;
const DECISION_TONE = { APPROVED: 'text-emerald-700', REJECTED: 'text-rose-700', NEEDS_CLARIFICATION: 'text-amber-700' } as const;

/** Approve, ask a question, or reject. A reason is required for the last two. */
function DecisionPanel({ expenseId, sendToFinance, onDone }: { expenseId: string; sendToFinance: boolean; onDone: (status: ExpenseStatus) => Promise<void> }) {
  const [comment, setComment] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const decide = useMutation({
    mutationFn: (decision: 'APPROVED' | 'REJECTED' | 'NEEDS_CLARIFICATION') =>
      api<{ status: ExpenseStatus }>('POST', `/corp/approvals/${expenseId}/decision`, { decision, ...(comment.trim() ? { comment: comment.trim() } : {}) }),
    onSuccess: ({ status }) => {
      setComment('');
      return onDone(status);
    },
  });
  const go = (d: 'APPROVED' | 'REJECTED' | 'NEEDS_CLARIFICATION') => {
    if (d !== 'APPROVED' && comment.trim().length < 3) {
      setLocalError('Please write a short reason first.');
      return;
    }
    setLocalError(null);
    decide.mutate(d);
  };
  return (
    <Panel title="Your decision" icon={Gavel} tone="blue" className="mb-5 max-w-2xl">
      <Notice error={localError ? new Error(localError) : decide.error} />
      <textarea
        className={input}
        rows={2}
        value={comment}
        maxLength={500}
        onChange={(e) => setComment(e.target.value)}
        placeholder="Comment (needed to reject or to ask a question)"
        aria-label="Comment"
      />
      <div className="mt-3 flex flex-wrap gap-3">
        <button className={btn} disabled={decide.isPending} onClick={() => go('APPROVED')}>
          <CheckCircle2 size={16} /> {sendToFinance ? 'Approve and send to finance' : 'Approve'}
        </button>
        <button className={btnGhost} disabled={decide.isPending} onClick={() => go('NEEDS_CLARIFICATION')}>
          <CircleHelp size={16} /> Ask a question
        </button>
        <button className={btnGhost} disabled={decide.isPending} onClick={() => go('REJECTED')}>
          <XCircle size={16} /> Reject
        </button>
      </div>
    </Panel>
  );
}

function AssignReviewer({ expense, onDone }: { expense: ExpenseDetail; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [memberId, setMemberId] = useState('');
  const people = useQuery({
    queryKey: ['people'],
    queryFn: () => api<{ id: string; name: string; active: boolean; role: string }[]>('GET', '/corp/employees'),
    enabled: open,
  });
  const role = expense.approvalStage === 'PENDING_MANAGER_APPROVAL' ? 'MANAGER' : 'FINANCE_ADMIN';
  const eligible = people.data?.filter((person) => person.active && person.role === role && person.id !== expense.submitter.id);
  const assign = useMutation({
    mutationFn: () => api('POST', `/corp/approvals/${expense.id}/assign-reviewer`, { memberId }),
    onSuccess: () => { setOpen(false); setMemberId(''); onDone(); },
  });
  return (
    <div className="mb-5 space-y-2">
      <button type="button" className={btnGhost} disabled={assign.isPending}
        onClick={() => { assign.reset(); setOpen(!open); }}>{open ? 'Close reviewer selection' : 'Assign reviewer'}</button>
      {assign.isSuccess && <Notice tone="success">Reviewer assigned.</Notice>}
      {open && <div className="max-w-md space-y-2">
        <Notice error={assign.error ?? people.error} />
        {people.isFetching && <p className="text-sm text-slate-500">Loading reviewers…</p>}
        {eligible?.length === 0 && <p className="text-sm text-slate-500">No eligible reviewer.</p>}
        <select aria-label="Reviewer" className={input} value={memberId} disabled={assign.isPending} onChange={(event) => setMemberId(event.target.value)}>
          <option value="">Choose a reviewer</option>
          {eligible?.map((person) => <option value={person.id} key={person.id}>{person.name}</option>)}
        </select>
        <button type="button" className={btn} disabled={!memberId || assign.isPending} onClick={() => assign.mutate()}>
          {assign.isPending ? 'Assigning…' : 'Confirm reviewer'}
        </button>
      </div>}
    </div>
  );
}

export default function ExpenseDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const q = useQuery({ queryKey: ['expense', id], queryFn: () => api<ExpenseDetail>('GET', `/corp/expenses/${id}`), retry: false });
  const done = () => {
    qc.invalidateQueries({ queryKey: ['expense', id] });
    qc.invalidateQueries({ queryKey: ['expenses'] });
    qc.invalidateQueries({ queryKey: ['approvals'] });
    qc.invalidateQueries({ queryKey: ['reimbursements'] });
    qc.invalidateQueries({ queryKey: ['reports'] });
  };
  const applyDecision = async (status: ExpenseStatus) => {
    const key = ['expense', id];
    await qc.cancelQueries({ queryKey: key });
    qc.setQueryData<ExpenseDetail>(key, (expense) => expense && ({
      ...expense, status, approvalStage: status === 'PENDING_FINANCE_APPROVAL' ? status : null,
      waitingFor: status === 'PENDING_FINANCE_APPROVAL' ? 'The finance team' : null,
      noEligibleApprover: false, canDecide: false,
    }));
    done();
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
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className={badgeClass(e.status)}>{STATUS_LABEL[e.status]}</span>
            {e.status === 'APPROVED' && (
              e.reimbursement?.status === 'REIMBURSED' ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2.5 py-0.5 text-xs font-medium text-teal-700 ring-1 ring-inset ring-teal-200">
                  <Banknote size={13} /> Reimbursed
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700 ring-1 ring-inset ring-amber-200">
                  Awaiting payout
                </span>
              )
            )}
          </div>
        }
      />
      <Notice error={submit.error ?? withdraw.error ?? remove.error} />
      {submit.error instanceof ApiError && submit.error.data?.details?.violations && (
        <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-4">
          <ViolationList items={submit.error.data.details.violations} />
        </div>
      )}

      {mine && e.status === 'NEEDS_CONFIRMATION' && (
        <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          We filled this in from your receipt. It has <strong>not</strong> been sent for approval. Please check it, then confirm.
        </p>
      )}
      {mine && (
        <div className="mb-5 flex flex-wrap gap-3">
          {e.status === 'NEEDS_CONFIRMATION' && (
            <>
              <Link to={`/expenses/${e.id}/confirm`} className={btn}>
                <CheckCircle2 size={16} /> Review and confirm
              </Link>
              <button
                className={btnGhost}
                disabled={remove.isPending}
                onClick={() => window.confirm('Discard this expense? The receipt stays saved, and you can start again from it.') && remove.mutate()}
              >
                <Trash2 size={16} /> Discard
              </button>
            </>
          )}
          {(e.status === 'DRAFT' || e.status === 'NEEDS_CLARIFICATION') && (
            <button className={btn} disabled={submit.isPending} onClick={() => submit.mutate()}>
              <Send size={16} /> Submit for approval
            </button>
          )}
          {EDITABLE.includes(e.status) && e.status !== 'NEEDS_CONFIRMATION' && (
            <Link to={`/expenses/${e.id}/edit`} className={btnGhost}>
              <Pencil size={16} /> Edit
            </Link>
          )}
          {e.status !== 'DRAFT' && e.status !== 'NEEDS_CONFIRMATION' && EDITABLE.includes(e.status) && (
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

      {e.approvalStage && (
        <p className="mb-5 text-sm text-slate-600">
          Waiting for <strong>{e.waitingFor}</strong> to decide.
          {e.noEligibleApprover && (
            <span className="ml-1 text-amber-700">
              {e.approvalStage === 'PENDING_MANAGER_APPROVAL'
                ? 'A finance admin needs to assign an active manager.'
                : 'No eligible finance reviewer has been assigned.'}
            </span>
          )}
        </p>
      )}
      {e.approvalStage && me.data?.organization?.role === 'FINANCE_ADMIN' && <AssignReviewer expense={e} onDone={done} />}
      {e.canDecide && <DecisionPanel expenseId={e.id} sendToFinance={e.approvalStage === 'PENDING_MANAGER_APPROVAL' && !e.receipts?.length} onDone={applyDecision} />}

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
            {e.reference && <Row label="Reference">{e.reference}</Row>}
            {e.status === 'APPROVED' && (
              <Row label="Reimbursement">
                {e.reimbursement?.status === 'REIMBURSED' ? (
                  <span className="text-emerald-700">
                    Paid{e.reimbursement.reimbursedAt ? ` on ${dayLabel(e.reimbursement.reimbursedAt)}` : ''}
                    {e.reimbursement.reference ? (
                      <> · UTR/Ref <span className="font-mono text-slate-800">{e.reimbursement.reference}</span></>
                    ) : null}
                    {e.reimbursement.recordedBy ? ` (by ${e.reimbursement.recordedBy})` : ''}
                  </span>
                ) : (
                  <span className="text-amber-700">
                    Awaiting reimbursement
                    {me.data?.organization?.role === 'FINANCE_ADMIN' && (
                      <> · <Link to="/reimbursements" className="font-medium text-primary-700 underline">Record payout</Link></>
                    )}
                  </span>
                )}
              </Row>
            )}
          </dl>
        </Panel>

        {(e.receipts?.length ?? 0) > 0 && (
          <Panel title="Receipt" icon={Paperclip} tone="slate" className="lg:col-span-2">
            <div className="space-y-4">
              {e.receipts!.map((r) => (
                <div key={r.id} className="space-y-2">
                  <ReceiptPreview receiptId={r.id} mimeType={r.mimeType} />
                  <div className="text-xs text-slate-500">
                    {r.mimeType} · {(r.sizeBytes / 1024).toFixed(1)} KB
                    {r.pageCount > 1 ? ` · ${r.pageCount} pages` : ''}
                  </div>
                </div>
              ))}
            </div>
          </Panel>
        )}

        {e.approvals.length > 0 && (
          <Panel title="Decisions" icon={Gavel} tone="blue" className="lg:col-span-5">
            <ul className="space-y-3">
              {e.approvals.map((a, i) => (
                <li key={i} className="text-sm">
                  <span className={`font-semibold ${DECISION_TONE[a.decision]}`}>{DECISION_TEXT[a.decision]}</span>
                  <span className="text-slate-600"> by {a.decidedBy}</span>
                  <span className="text-xs text-slate-400"> · {new Date(a.decidedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span>
                  {a.comment && <div className="mt-0.5 text-slate-700">“{a.comment}”</div>}
                </li>
              ))}
            </ul>
          </Panel>
        )}

        {e.duplicates && (e.duplicates.items.length > 0 || e.duplicates.hiddenCount > 0) && (
          <div className="lg:col-span-5"><DuplicateNotice d={e.duplicates} /></div>
        )}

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
                {timelineNote(t) && <div className="text-xs text-slate-600">{timelineNote(t)}</div>}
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
