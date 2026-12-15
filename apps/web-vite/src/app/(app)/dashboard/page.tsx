import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Building2, Camera, Sparkles } from 'lucide-react';
import { api } from '../../_lib/api';
import { ROLE_LABEL } from '../../_lib/types';
import type { ExpenseRow } from '../../_lib/expense';
import { inr } from '../../_lib/format';
import { Loading, Notice, PageHeader, Panel, btn, btnGhost, useMe } from '../../_components/Shell';

interface Org {
  id: string;
  name: string;
  legalName: string | null;
  gstin: string | null;
  defaultCurrency: string;
  timezone: string;
}

interface Accuracy {
  confirmed: number;
  untouched: number;
  perField: Record<string, { compared: number; unchanged: number; pct: number | null }>;
  account: { suggested: number; accepted: number; pct: number | null };
}
const FIELD_LABEL: Record<string, string> = { merchant: 'Merchant', expenseDate: 'Date', amountMinor: 'Amount', supplierGstin: 'GSTIN' };

/** For finance: how often employees had to correct what the AI read. This is the evidence for the pilot. */
function AiAccuracy() {
  const q = useQuery({ queryKey: ['ai-accuracy'], queryFn: () => api<Accuracy>('GET', '/corp/ai/accuracy') });
  if (!q.data || q.data.confirmed === 0) return null;
  const a = q.data;
  return (
    <Panel title="How accurate is the AI?" icon={Sparkles} tone="purple" className="mt-5 max-w-xl">
      <p className="mb-3 text-xs text-slate-500">
        From {a.confirmed} receipt{a.confirmed === 1 ? '' : 's'} that employees confirmed. {a.untouched} needed no correction.
      </p>
      <dl className="grid grid-cols-2 gap-y-1.5 text-sm">
        {Object.entries(FIELD_LABEL).map(([k, label]) => (
          <div key={k} className="contents">
            <dt className="text-slate-500">{label} correct</dt>
            <dd className="font-medium text-slate-800">{a.perField[k]?.pct == null ? 'not read yet' : `${a.perField[k].pct}%`}</dd>
          </div>
        ))}
        <dt className="text-slate-500">Account suggestion accepted</dt>
        <dd className="font-medium text-slate-800">{a.account.pct == null ? 'none suggested' : `${a.account.pct}%`}</dd>
      </dl>
    </Panel>
  );
}

// Home screen: who you are signed in as, your organisation, and shortcuts to add an expense.
export default function Home() {
  const me = useMe();
  const org = useQuery({ queryKey: ['organization'], queryFn: () => api<Org>('GET', '/corp/organization') });
  const m = me.data?.organization;
  const approved = useQuery({
    queryKey: ['expenses', 'recent-approved'],
    queryFn: () => api<{ items: ExpenseRow[]; total: number }>('GET', '/corp/expenses?scope=all&status=APPROVED&limit=5'),
    enabled: m?.role === 'FINANCE_ADMIN',
    refetchInterval: 30_000,
  });
  if (org.isLoading) return <Loading />;

  return (
    <>
      <PageHeader title={`Hello, ${me.data?.user.name ?? ''}`} subtitle={m ? ROLE_LABEL[m.role] : undefined}
        action={
          <div className="flex flex-wrap gap-2">
            <Link to="/expenses/scan" className={btnGhost}>
              <Camera size={16} /> Scan receipt
            </Link>
            <Link to="/expenses/new" className={btn}>Add expense</Link>
          </div>
        }
      />
      <Notice error={org.error} />
      {org.data && (
        <Panel title="Your organisation" icon={Building2} tone="blue" className="max-w-xl">
          <dl className="grid grid-cols-3 gap-y-2 text-sm">
            <dt className="text-slate-500">Name</dt>
            <dd className="col-span-2 font-medium text-slate-800">{org.data.name}</dd>
            {org.data.legalName && (
              <>
                <dt className="text-slate-500">Legal name</dt>
                <dd className="col-span-2 text-slate-800">{org.data.legalName}</dd>
              </>
            )}
            {org.data.gstin && (
              <>
                <dt className="text-slate-500">GSTIN</dt>
                <dd className="col-span-2 font-mono text-slate-800">{org.data.gstin}</dd>
              </>
            )}
            <dt className="text-slate-500">Currency</dt>
            <dd className="col-span-2 text-slate-800">{org.data.defaultCurrency}</dd>
          </dl>
        </Panel>
      )}
      {m?.role === 'FINANCE_ADMIN' && (
        <>
          <Panel title={`Approved expenses (${approved.data?.total ?? 0})`} className="mt-5 max-w-xl">
            {approved.isLoading && <Loading />}
            <Notice error={approved.error} />
            {approved.data?.items.length === 0 && <p className="text-sm text-slate-500">No approved expenses yet.</p>}
            <ul className="divide-y divide-slate-100">
              {approved.data?.items.map((expense) => (
                <li key={expense.id}>
                  <Link to={`/expenses/${expense.id}`} className="flex justify-between gap-4 py-3 text-sm text-blue-700 hover:underline">
                    <span>{expense.merchant}</span><span>{inr(expense.amountMinor)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
          <AiAccuracy />
        </>
      )}
    </>
  );
}
