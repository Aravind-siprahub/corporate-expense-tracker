import { Link, Navigate } from 'react-router-dom';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Inbox } from 'lucide-react';
import { api } from '../../_lib/api';
import { dayLabel, inr } from '../../_lib/format';
import { SEVERITY_BADGE, SEVERITY_LABEL, type PolicySeverity } from '../../_lib/policy';
import { EmptyState, Loading, Notice, PageHeader, Panel, useMe } from '../../_components/Shell';

interface Item {
  id: string;
  merchant: string;
  expenseDate: string;
  amountMinor: number;
  businessPurpose: string;
  submittedAt: string | null;
  submitter: { id: string; name: string };
  flag: PolicySeverity | null;
  decision?: 'APPROVED' | 'REJECTED' | 'NEEDS_CLARIFICATION';
  comment?: string | null;
}
interface Page {
  items: Item[];
  total: number;
}

const DECISION_LABEL = { APPROVED: 'Approved', REJECTED: 'Rejected', NEEDS_CLARIFICATION: 'Question asked' } as const;
const DECISION_BADGE = {
  APPROVED: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  REJECTED: 'bg-rose-50 text-rose-700 ring-rose-200',
  NEEDS_CLARIFICATION: 'bg-amber-50 text-amber-800 ring-amber-200',
} as const;

function age(iso: string | null): string {
  if (!iso) return '';
  const hours = Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000);
  if (hours < 1) return 'just now';
  if (hours < 24) return `${hours}h waiting`;
  return `${Math.floor(hours / 24)}d waiting`;
}

export default function ApprovalsGate() {
  const me = useMe();
  if (me.isLoading) return <Loading />;
  const role = me.data?.organization?.role;
  if (role !== 'FINANCE_ADMIN' && role !== 'MANAGER') return <Navigate to="/dashboard" replace />;
  return <Approvals />;
}

function Approvals() {
  const [view, setView] = useState<'pending' | 'decided'>('pending');
  const q = useQuery({
    queryKey: ['approvals', view],
    queryFn: () => api<Page>('GET', `/corp/approvals?view=${view}&limit=50`),
    refetchInterval: 30_000,
  });
  const items = q.data?.items ?? [];

  return (
    <>
      <PageHeader title="Approvals" subtitle="Expenses waiting for your decision" />
      <div className="mb-4 flex gap-2">
        {(['pending', 'decided'] as const).map((v) => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${view === v ? 'bg-primary-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'}`}
          >
            {v === 'pending' ? 'Waiting for me' : 'Decided by me'}
            {v === 'pending' && view === 'pending' && q.data ? ` (${q.data.total})` : ''}
          </button>
        ))}
      </div>
      <Notice error={q.error} />
      {q.isLoading ? (
        <Loading />
      ) : items.length === 0 ? (
        <Panel>
          <EmptyState icon={view === 'pending' ? CheckCircle2 : Inbox} title={view === 'pending' ? 'Nothing is waiting for you' : 'You have not decided anything yet'} text={view === 'pending' ? 'New expenses that need your decision appear here.' : undefined} />
        </Panel>
      ) : (
        <Panel className="!p-2">
          <ul className="divide-y divide-slate-100">
            {items.map((e) => (
              <li key={e.id}>
                <Link to={`/expenses/${e.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl px-3 py-3.5 transition hover:bg-slate-50">
                  <div className="min-w-[12rem] flex-1">
                    <div className="truncate text-sm font-semibold text-slate-800">
                      {e.merchant} <span className="font-normal text-slate-500">· {e.submitter.name}</span>
                    </div>
                    <div className="truncate text-xs text-slate-500">
                      {dayLabel(e.expenseDate)} · {e.businessPurpose}
                      {view === 'pending' && e.submittedAt ? ` · ${age(e.submittedAt)}` : ''}
                    </div>
                    {view === 'decided' && e.comment && <div className="truncate text-xs text-slate-500">“{e.comment}”</div>}
                  </div>
                  {e.flag && view === 'pending' && (
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${SEVERITY_BADGE[e.flag]}`}>
                      {e.flag === 'WARN' ? 'Rule warning' : SEVERITY_LABEL[e.flag]}
                    </span>
                  )}
                  {view === 'decided' && e.decision && (
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${DECISION_BADGE[e.decision]}`}>{DECISION_LABEL[e.decision]}</span>
                  )}
                  <div className="w-28 text-right text-sm font-semibold text-slate-900">{inr(e.amountMinor)}</div>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}
