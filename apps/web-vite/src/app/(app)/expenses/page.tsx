import { Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Receipt, Camera } from 'lucide-react';
import { api } from '../../_lib/api';
import { dayLabel, inr } from '../../_lib/format';
import { STATUS_LABEL, badgeClass, type ExpenseRow, type ExpenseStatus } from '../../_lib/expense';
import { EmptyState, Loading, Notice, PageHeader, Panel, btn, btnGhost, input, useMe } from '../../_components/Shell';

interface Page {
  items: ExpenseRow[];
  page: number;
  limit: number;
  total: number;
}
const LIMIT = 20;

export default function Expenses() {
  const me = useMe();
  const role = me.data?.organization?.role;
  const memberId = me.data?.organization?.memberId;
  const [status, setStatus] = useState<'' | ExpenseStatus>('');
  const [scope, setScope] = useState<'all' | 'mine'>('all');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);

  // Wait a moment after typing before asking the server.
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const qs = new URLSearchParams({ page: String(page), limit: String(LIMIT), scope });
  if (status) qs.set('status', status);
  if (q) qs.set('q', q);
  const list = useQuery({
    queryKey: ['expenses', page, status, scope, q],
    queryFn: () => api<Page>('GET', `/corp/expenses?${qs}`),
    placeholderData: (prev) => prev,
  });

  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / LIMIT));
  const showTeam = role === 'MANAGER' || role === 'FINANCE_ADMIN';

  return (
    <>
      <PageHeader
        title="Expenses"
        subtitle={scope === 'mine' || !showTeam ? 'Your expenses' : role === 'MANAGER' ? 'You and your team' : 'Everyone in the organisation'}
        action={
          <div className="flex flex-wrap gap-2">
            <Link to="/expenses/scan" className={btnGhost}>
              <Camera size={16} /> Scan receipt
            </Link>
            <Link to="/expenses/new" className={btn}>
              <Plus size={16} /> Add expense
            </Link>
          </div>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input className={`${input} !w-56`} placeholder="Search merchant or purpose" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
        <select
          className={`${input} !w-auto`}
          value={status}
          aria-label="Filter by status"
          onChange={(e) => {
            setStatus(e.target.value as '' | ExpenseStatus);
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          {(Object.keys(STATUS_LABEL) as ExpenseStatus[]).map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </select>
        {showTeam && (
          <select
            className={`${input} !w-auto`}
            value={scope}
            aria-label="Whose expenses"
            onChange={(e) => {
              setScope(e.target.value as 'all' | 'mine');
              setPage(1);
            }}
          >
            <option value="all">{role === 'MANAGER' ? 'Me and my team' : 'Everyone'}</option>
            <option value="mine">Only mine</option>
          </select>
        )}
      </div>

      <Notice error={list.error} />
      {list.isLoading ? (
        <Loading />
      ) : (list.data?.items.length ?? 0) === 0 ? (
        <Panel>
          <EmptyState
            icon={Receipt}
            title={q || status ? 'No expenses match' : 'No expenses yet'}
            text={q || status ? 'Try a different search or filter.' : 'Add your first business expense.'}
            action={
              !q && !status ? (
                <Link to="/expenses/new" className={btn}>
                  <Plus size={16} /> Add expense
                </Link>
              ) : undefined
            }
          />
        </Panel>
      ) : (
        <Panel className="!p-2">
          <ul className="divide-y divide-slate-100">
            {list.data!.items.map((e) => (
              <li key={e.id}>
                <Link to={`/expenses/${e.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl px-3 py-3.5 transition hover:bg-slate-50">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-slate-800">{e.merchant}</div>
                    <div className="truncate text-xs text-slate-500">
                      {dayLabel(e.expenseDate)} · {e.businessPurpose}
                      {e.submitter.id !== memberId ? ` · ${e.submitter.name}` : ''}
                    </div>
                  </div>
                  <span className={badgeClass(e.status)}>{STATUS_LABEL[e.status]}</span>
                  <div className="w-28 text-right text-sm font-semibold text-slate-900">{inr(e.amountMinor)}</div>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {pages > 1 && (
        <div className="mt-4 flex items-center justify-between text-sm text-slate-500">
          <span>
            Page {page} of {pages} · {list.data?.total} expenses
          </span>
          <div className="flex gap-2">
            <button className="rounded-lg border border-slate-200 px-3 py-1.5 disabled:opacity-40" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Previous
            </button>
            <button className="rounded-lg border border-slate-200 px-3 py-1.5 disabled:opacity-40" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Next
            </button>
          </div>
        </div>
      )}
    </>
  );
}
