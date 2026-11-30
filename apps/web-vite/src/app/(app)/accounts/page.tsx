import { Navigate } from 'react-router-dom';
import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Plus, Upload } from 'lucide-react';
import { api, ApiError } from '../../_lib/api';
import { Label, Loading, Notice, PageHeader, Panel, btn, btnGhost, input, useMe } from '../../_components/Shell';

interface Account {
  id: string;
  code: string;
  name: string;
  description: string | null;
  parentId: string | null;
  active: boolean;
  expenseCount: number;
}

/** Accounts are managed by finance admins; everyone else is sent home (the server refuses them as well). */
export default function AccountsGate() {
  const me = useMe();
  if (me.isLoading) return <Loading />;
  if (me.data?.organization?.role !== 'FINANCE_ADMIN') return <Navigate to="/dashboard" replace />;
  return <Accounts />;
}

/** Child accounts directly under their parent, so the list reads like the chart. */
function orderTree(list: Account[]): { a: Account; depth: number }[] {
  const byParent = new Map<string | null, Account[]>();
  const ids = new Set(list.map((a) => a.id));
  for (const a of list) {
    const key = a.parentId && ids.has(a.parentId) ? a.parentId : null;
    byParent.set(key, [...(byParent.get(key) ?? []), a]);
  }
  const out: { a: Account; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const a of byParent.get(parent) ?? []) {
      out.push({ a, depth });
      walk(a.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

function Accounts() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['accounts'], queryFn: () => api<Account[]>('GET', '/corp/accounts') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['accounts'] });

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [parentId, setParentId] = useState('');
  const [editing, setEditing] = useState<Account | null>(null);
  const [csv, setCsv] = useState('');
  const [importResult, setImportResult] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const create = useMutation({
    mutationFn: () => api('POST', '/corp/accounts', { code, name, description: description.trim() || null, parentId: parentId || null }),
    onSuccess: () => {
      setCode('');
      setName('');
      setDescription('');
      setParentId('');
      refresh();
    },
  });
  const update = useMutation({
    mutationFn: (v: { id: string; patch: Record<string, unknown> }) => api('PATCH', `/corp/accounts/${v.id}`, v.patch),
    onSuccess: () => {
      setEditing(null);
      refresh();
    },
  });
  const remove = useMutation({ mutationFn: (id: string) => api('DELETE', `/corp/accounts/${id}`), onSuccess: refresh });
  const importCsv = useMutation({
    mutationFn: () => api<{ created: number }>('POST', '/corp/accounts/import', { csv }),
    onSuccess: (r) => {
      setImportResult(`Imported ${r.created} accounts.`);
      setCsv('');
      refresh();
    },
    onError: () => setImportResult(null),
  });

  const rows = orderTree(list.data ?? []);
  const problems = importCsv.error instanceof ApiError ? (importCsv.error.data?.problems ?? []) : [];

  return (
    <>
      <PageHeader title="Chart of accounts" subtitle="The categories your expenses are coded to. The description helps the AI choose the right one later." />
      <Notice error={list.error ?? update.error ?? remove.error} />
      <div className="grid gap-5 lg:grid-cols-5">
        <Panel title={`Accounts (${rows.length})`} icon={BookOpen} tone="purple" className="lg:col-span-3">
          {list.isLoading ? (
            <Loading />
          ) : rows.length === 0 ? (
            <p className="text-sm text-slate-500">No accounts yet. Add one, or import your chart from a CSV file.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {rows.map(({ a, depth }) => (
                <li key={a.id} className={`py-3 ${a.active ? '' : 'opacity-50'}`} style={{ paddingLeft: depth * 20 }}>
                  {editing?.id === a.id ? (
                    <form
                      className="space-y-2"
                      onSubmit={(e: FormEvent) => {
                        e.preventDefault();
                        update.mutate({ id: a.id, patch: { name: editing.name, description: editing.description?.trim() || null, ...(a.expenseCount === 0 ? { code: editing.code } : {}) } });
                      }}
                    >
                      <div className="flex gap-2">
                        <input className={`${input} !w-32 font-mono`} value={editing.code} disabled={a.expenseCount > 0} onChange={(e) => setEditing({ ...editing, code: e.target.value })} aria-label="Code" />
                        <input className={input} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} aria-label="Name" required />
                      </div>
                      <input className={input} value={editing.description ?? ''} onChange={(e) => setEditing({ ...editing, description: e.target.value })} placeholder="What belongs here?" aria-label="Description" />
                      <div className="flex gap-2">
                        <button className={btn} disabled={update.isPending}>Save</button>
                        <button type="button" className={btnGhost} onClick={() => setEditing(null)}>Cancel</button>
                      </div>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-[13rem] flex-1">
                        <div className="text-sm font-semibold text-slate-800">
                          <span className="mr-2 font-mono text-xs text-slate-500">{a.code}</span>
                          {a.name}
                          {!a.active && <span className="ml-2 text-xs font-normal text-slate-500">(inactive)</span>}
                        </div>
                        {a.description && <div className="text-xs text-slate-500">{a.description}</div>}
                      </div>
                      <div className="flex items-center gap-2 text-xs">
                        <button className={`${btnGhost} !px-2 !py-1`} onClick={() => setEditing(a)}>Edit</button>
                        <button className={`${btnGhost} !px-2 !py-1`} onClick={() => update.mutate({ id: a.id, patch: { active: !a.active } })}>
                          {a.active ? 'Deactivate' : 'Activate'}
                        </button>
                        {a.expenseCount === 0 && (
                          <button
                            className={`${btnGhost} !px-2 !py-1`}
                            onClick={() => window.confirm(`Delete ${a.code} ${a.name}?`) && remove.mutate(a.id)}
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <div className="space-y-5 lg:col-span-2">
          <Panel title="Add an account" icon={Plus} tone="green">
            <Notice error={create.error} />
            <form
              className="space-y-3"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                create.mutate();
              }}
            >
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <Label>Code</Label>
                  <input className={`${input} font-mono uppercase`} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} required maxLength={20} placeholder="6120" />
                </div>
                <div className="col-span-2">
                  <Label>Name</Label>
                  <input className={input} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} placeholder="Local travel" />
                </div>
              </div>
              <div>
                <Label>Description (helps the AI)</Label>
                <input className={input} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} placeholder="Taxi, auto, metro for work trips" />
              </div>
              <div>
                <Label>Sits under (optional)</Label>
                <select className={input} value={parentId} onChange={(e) => setParentId(e.target.value)}>
                  <option value="">Top level</option>
                  {(list.data ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <button className={`${btn} w-full`} disabled={create.isPending}>
                {create.isPending ? 'Adding…' : 'Add account'}
              </button>
            </form>
          </Panel>

          <Panel title="Import from CSV" icon={Upload} tone="amber">
            <p className="mb-3 text-xs text-slate-500">
              Columns: <code>code,name,description,parentCode</code>. If any row has a problem, nothing is imported and every problem is listed.
            </p>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              className="mb-2 block w-full text-xs"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) setCsv(await f.text());
                setImportResult(null);
              }}
            />
            <textarea className={`${input} font-mono text-xs`} rows={5} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'code,name,description,parentCode\n6120,Local travel,"Taxi, auto, metro",'} aria-label="CSV text" />
            <Notice error={importCsv.error} />
            {problems.length > 0 && (
              <ul className="mt-2 max-h-40 list-disc space-y-1 overflow-auto pl-5 text-xs text-rose-700">
                {problems.map((p, i) => (
                  <li key={i}>
                    Line {p.line}: {p.message}
                  </li>
                ))}
              </ul>
            )}
            {importResult && <p className="mt-2 text-sm text-emerald-700">{importResult}</p>}
            <button className={`${btnGhost} mt-3 w-full`} disabled={importCsv.isPending || !csv.trim()} onClick={() => importCsv.mutate()}>
              {importCsv.isPending ? 'Importing…' : 'Import accounts'}
            </button>
          </Panel>
        </div>
      </div>
    </>
  );
}
