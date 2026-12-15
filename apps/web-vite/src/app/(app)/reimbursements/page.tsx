import { Link } from 'react-router-dom';
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, CheckCircle2, Download, Inbox, Search, Wallet, X } from 'lucide-react';
import { api, apiBlob } from '../../_lib/api';
import { dayLabel, inr } from '../../_lib/format';
import { PAYMENT_LABEL } from '../../_lib/expense';
import {
  EmptyState,
  Label,
  Loading,
  Notice,
  PageHeader,
  Panel,
  StatCard,
  btn,
  btnGhost,
  input,
  useMe,
} from '../../_components/Shell';

interface ReimbursementItem {
  expenseId: string;
  expenseReference: string;
  merchant: string;
  expenseDate: string;
  amountMinor: number;
  currency: string;
  paymentMethod: string;
  businessPurpose: string;
  glAccount: { id: string; code: string; name: string } | null;
  submitter: { id: string; name: string; email: string; employeeCode: string | null };
  status: 'PENDING' | 'REIMBURSED';
  reimbursedAt: string | null;
  reference: string | null;
  recordedBy: string | null;
}

interface ReimbursementPage {
  items: ReimbursementItem[];
  page: number;
  limit: number;
  total: number;
  totalAmountMinor: number;
}

const todayIso = () => new Date().toISOString().slice(0, 10);

function MarkReimbursedModal({
  item,
  onClose,
  onSaved,
}: {
  item: ReimbursementItem;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [reimbursedAt, setReimbursedAt] = useState(todayIso);
  const [reference, setReference] = useState('');

  const mark = useMutation({
    mutationFn: () =>
      api('POST', `/corp/reimbursements/${item.expenseId}/mark`, {
        reimbursedAt,
        reference: reference.trim(),
      }),
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (reference.trim().length < 2) return;
    mark.mutate();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="mark-reimbursed-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 id="mark-reimbursed-title" className="text-lg font-bold text-slate-900">
              Mark reimbursed
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {item.merchant} · {item.submitter.name} · <strong>{inr(item.amountMinor)}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <X size={18} />
          </button>
        </div>

        <Notice error={mark.error} />

        <form onSubmit={submit} className="space-y-4">
          <div>
            <Label>Reimbursement date</Label>
            <input
              type="date"
              className={input}
              value={reimbursedAt}
              max={todayIso()}
              onChange={(e) => setReimbursedAt(e.target.value)}
              required
            />
          </div>
          <div>
            <Label>Payment / UTR reference</Label>
            <input
              type="text"
              className={`${input} font-mono`}
              placeholder="e.g. UTR402918374650 or NEFT-2026-12"
              value={reference}
              maxLength={120}
              onChange={(e) => setReference(e.target.value)}
              autoFocus
              required
            />
            <p className="mt-1 text-xs text-slate-500">
              Recorded in the audit trail and sent to {item.submitter.name}.
            </p>
          </div>

          <div className="flex justify-end gap-2.5 pt-2">
            <button type="button" className={btnGhost} onClick={onClose} disabled={mark.isPending}>
              Cancel
            </button>
            <button
              type="submit"
              className={btn}
              disabled={mark.isPending || reference.trim().length < 2 || !reimbursedAt}
            >
              <CheckCircle2 size={16} />
              {mark.isPending ? 'Saving…' : 'Confirm payout'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function ReimbursementsPage() {
  const me = useMe();
  const qc = useQueryClient();
  const role = me.data?.organization?.role;
  const isFinance = role === 'FINANCE_ADMIN';

  const [status, setStatus] = useState<'pending' | 'reimbursed'>('pending');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<ReimbursementItem | null>(null);
  const [exportError, setExportError] = useState<unknown>(null);
  const [exporting, setExporting] = useState(false);

  const params = new URLSearchParams({ status, limit: '50' });
  if (search.trim()) params.set('q', search.trim());

  const q = useQuery({
    queryKey: ['reimbursements', status, search.trim()],
    queryFn: () => api<ReimbursementPage>('GET', `/corp/reimbursements?${params.toString()}`),
    refetchInterval: 30_000,
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['reimbursements'] });
    qc.invalidateQueries({ queryKey: ['expenses'] });
    qc.invalidateQueries({ queryKey: ['expense'] });
  };

  const downloadCsv = async () => {
    setExportError(null);
    setExporting(true);
    try {
      const exportParams = new URLSearchParams({ status, format: 'accounting' });
      if (search.trim()) exportParams.set('q', search.trim());
      const blob = await apiBlob(`/corp/reimbursements/export?${exportParams.toString()}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `reimbursements-${status}-${todayIso()}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(err);
    } finally {
      setExporting(false);
    }
  };

  const items = q.data?.items ?? [];
  const totalCount = q.data?.total ?? 0;
  const totalAmountMinor = q.data?.totalAmountMinor ?? 0;

  const subtitle = isFinance
    ? 'Record bank/UTR payouts for approved expenses and export payroll reports'
    : role === 'MANAGER'
      ? 'Track payout status for your approved expenses and your team’s'
      : 'Track payout status and bank references for your approved expenses';

  return (
    <>
      <PageHeader
        title="Reimbursements"
        subtitle={subtitle}
        action={
          isFinance ? (
            <button className={btnGhost} onClick={downloadCsv} disabled={exporting || !q.data || totalCount === 0}>
              <Download size={16} />
              {exporting ? 'Exporting…' : 'Accounting CSV'}
            </button>
          ) : undefined
        }
      />

      <Notice error={q.error ?? exportError} />

      <div className="mb-5 grid gap-4 sm:grid-cols-2">
        <StatCard
          label={status === 'pending' ? 'Awaiting reimbursement' : 'Reimbursed total'}
          value={inr(totalAmountMinor)}
          tone={status === 'pending' ? 'amber' : 'green'}
          icon={status === 'pending' ? Wallet : Banknote}
          hint={`${totalCount} approved ${totalCount === 1 ? 'expense' : 'expenses'}`}
        />
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          {(['pending', 'reimbursed'] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStatus(s)}
              className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
                status === s
                  ? 'bg-primary-600 text-white'
                  : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
              }`}
            >
              {s === 'pending' ? 'Awaiting payout' : 'Reimbursed'}
              {status === s && q.data ? ` (${q.data.total})` : ''}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search merchant or UTR…"
            maxLength={100}
            className={`${input} pl-9 py-2`}
          />
        </div>
      </div>

      {q.isLoading ? (
        <Loading />
      ) : items.length === 0 ? (
        <Panel>
          <EmptyState
            icon={status === 'pending' ? CheckCircle2 : Inbox}
            title={
              status === 'pending'
                ? 'No approved expenses are awaiting reimbursement'
                : 'No reimbursed expenses yet'
            }
            text={
              status === 'pending'
                ? 'Once expenses are approved, they appear here until paid out.'
                : 'Completed payouts and UTR references appear here.'
            }
          />
        </Panel>
      ) : (
        <Panel className="!p-2">
          <ul className="divide-y divide-slate-100">
            {items.map((item) => (
              <li
                key={item.expenseId}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-3 py-3.5 transition hover:bg-slate-50"
              >
                <Link to={`/expenses/${item.expenseId}`} className="min-w-[14rem] flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-semibold text-slate-800">{item.merchant}</span>
                    <span className="text-xs text-slate-500">· {item.submitter.name}</span>
                    <span className="font-mono text-[11px] text-slate-400">{item.expenseReference}</span>
                  </div>
                  <div className="mt-0.5 truncate text-xs text-slate-500">
                    {dayLabel(item.expenseDate)} · {PAYMENT_LABEL[item.paymentMethod] ?? item.paymentMethod}
                    {item.glAccount ? ` · ${item.glAccount.code} ${item.glAccount.name}` : ''} · {item.businessPurpose}
                  </div>
                  {item.status === 'REIMBURSED' && (
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-emerald-700">
                      <span className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 font-medium ring-1 ring-inset ring-emerald-200">
                        Reimbursed {item.reimbursedAt ? dayLabel(item.reimbursedAt) : ''}
                      </span>
                      {item.reference && (
                        <span className="font-mono text-slate-600">UTR/Ref: {item.reference}</span>
                      )}
                      {item.recordedBy && <span className="text-slate-400">by {item.recordedBy}</span>}
                    </div>
                  )}
                </Link>

                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <div className="text-sm font-bold text-slate-900">{inr(item.amountMinor)}</div>
                    {item.status === 'PENDING' && !isFinance && (
                      <div className="text-[11px] font-medium text-amber-700">Awaiting payout</div>
                    )}
                  </div>
                  {isFinance && item.status === 'PENDING' && (
                    <button
                      type="button"
                      className={btn}
                      onClick={() => setSelected(item)}
                    >
                      <Banknote size={15} />
                      Mark reimbursed
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {selected && (
        <MarkReimbursedModal
          item={selected}
          onClose={() => setSelected(null)}
          onSaved={refresh}
        />
      )}
    </>
  );
}
