import { Navigate } from 'react-router-dom';
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Plus, ShieldCheck, Zap } from 'lucide-react';
import { api } from '../../_lib/api';
import { formatAmountInput, inr, toPaise, toRupeesText, today } from '../../_lib/format';
import {
  POLICY_TYPES,
  SEVERITY_BADGE,
  SEVERITY_HELP,
  SEVERITY_LABEL,
  type Policy,
  type PolicySeverity,
  type PolicyType,
  type Violation,
} from '../../_lib/policy';
import { Label, Loading, Notice, PageHeader, Panel, btn, btnGhost, input, useMe } from '../../_components/Shell';
import { ViolationList } from '../../_components/Violations';

interface Account {
  id: string;
  code: string;
  name: string;
}

export default function PoliciesGate() {
  const me = useMe();
  if (me.isLoading) return <Loading />;
  const role = me.data?.organization?.role;
  if (role !== 'FINANCE_ADMIN' && role !== 'MANAGER') return <Navigate to="/dashboard" replace />;
  return <Policies canEdit={role === 'FINANCE_ADMIN'} />;
}

/** The number a rule needs, as shown to people. */
function summary(p: Policy): string {
  const t = POLICY_TYPES[p.type];
  const v = p.params[t.field];
  const value = t.unit === 'days' ? `${v} day${v === 1 ? '' : 's'}` : inr(v);
  return `${t.label}: ${value}`;
}

/** The text in the value box turned into the number the server wants (paise, or days). */
function toParam(type: PolicyType, text: string): number | null {
  if (POLICY_TYPES[type].unit === 'days') {
    const n = Number(text);
    return Number.isInteger(n) && n >= 1 && n <= 30 ? n : null;
  }
  return toPaise(text);
}

function Policies({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const org = useQuery({ queryKey: ['organization'], queryFn: () => api<{ autoApproveEnabled: boolean }>('GET', '/corp/organization') });
  const setAuto = useMutation({
    mutationFn: (on: boolean) => api('PATCH', '/corp/organization', { autoApproveEnabled: on }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['organization'] }),
  });
  const list = useQuery({ queryKey: ['policies'], queryFn: () => api<Policy[]>('GET', '/corp/policies') });
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => api<Account[]>('GET', '/corp/accounts') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['policies'] });

  // add form
  const [name, setName] = useState('');
  const [type, setType] = useState<PolicyType>('PER_EXPENSE_LIMIT');
  const [value, setValue] = useState('');
  const [severity, setSeverity] = useState<PolicySeverity>('WARN');
  const [scope, setScope] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const meta = POLICY_TYPES[type];

  const create = useMutation({
    mutationFn: (v: { params: Record<string, number> }) =>
      api('POST', '/corp/policies', { name, type, params: v.params, severity, glAccountId: scope || null }),
    onSuccess: () => {
      setName('');
      setValue('');
      setScope('');
      refresh();
    },
  });

  // editing
  const [editing, setEditing] = useState<{ p: Policy; name: string; value: string; severity: PolicySeverity; scope: string } | null>(null);
  const update = useMutation({
    mutationFn: (v: { id: string; patch: Record<string, unknown> }) => api('PATCH', `/corp/policies/${v.id}`, v.patch),
    onSuccess: () => {
      setEditing(null);
      refresh();
    },
  });
  const remove = useMutation({ mutationFn: (id: string) => api('DELETE', `/corp/policies/${id}`), onSuccess: refresh });

  // test panel
  const [tAmount, setTAmount] = useState('');
  const [tDate, setTDate] = useState(today());
  const [tAccount, setTAccount] = useState('');
  const [tGst, setTGst] = useState(false);
  const [tRule, setTRule] = useState('');
  const [result, setResult] = useState<{ violations: Violation[]; blocked: boolean } | null>(null);
  const test = useMutation({
    mutationFn: (amountMinor: number) =>
      api<{ violations: Violation[]; blocked: boolean }>('POST', '/corp/policies/preview', {
        amountMinor,
        expenseDate: tDate,
        glAccountId: tAccount || null,
        supplierGstin: tGst ? '27AAPFU0939F1ZV' : null,
        ruleId: tRule || undefined,
      }),
    onSuccess: setResult,
  });

  const rules = list.data ?? [];

  return (
    <>
      <PageHeader
        title="Expense policies"
        subtitle={canEdit ? 'Rules checked when an expense is submitted. You set every limit; nothing is pre-filled.' : 'The rules expenses are checked against.'}
      />
      <Notice error={list.error ?? update.error ?? remove.error} />
      <div className="grid gap-5 lg:grid-cols-5">
        <Panel title={`Rules (${rules.length})`} icon={ShieldCheck} tone="purple" className="lg:col-span-3">
          {list.isLoading ? (
            <Loading />
          ) : rules.length === 0 ? (
            <p className="text-sm text-slate-500">
              {canEdit ? 'No rules yet, so every expense is accepted as it is. Add a rule on the right.' : 'No rules have been set up yet.'}
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {rules.map((p) => (
                <li key={p.id} className={`py-3 ${p.active ? '' : 'opacity-50'}`}>
                  {editing?.p.id === p.id ? (
                    <form
                      className="space-y-2"
                      onSubmit={(e: FormEvent) => {
                        e.preventDefault();
                        const param = toParam(p.type, editing.value);
                        if (param == null) return setFormError('Enter a valid number.');
                        setFormError(null);
                        update.mutate({
                          id: p.id,
                          patch: {
                            name: editing.name,
                            params: { [POLICY_TYPES[p.type].field]: param },
                            ...(p.type !== 'APPROVAL_THRESHOLD' ? { severity: editing.severity } : {}),
                            glAccountId: editing.scope || null,
                          },
                        });
                      }}
                    >
                      <input className={input} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} aria-label="Name" required minLength={2} />
                      <div className="flex flex-wrap gap-2">
                        <input
                          className={`${input} !w-40`}
                          inputMode="decimal"
                          value={editing.value}
                          onChange={(e) => setEditing({ ...editing, value: POLICY_TYPES[p.type].unit === 'days' ? e.target.value.replace(/\D/g, '') : formatAmountInput(e.target.value) })}
                          aria-label={POLICY_TYPES[p.type].valueLabel}
                        />
                        {p.type !== 'APPROVAL_THRESHOLD' && (
                          <select className={`${input} !w-auto`} value={editing.severity} onChange={(e) => setEditing({ ...editing, severity: e.target.value as PolicySeverity })} aria-label="Severity">
                            {(Object.keys(SEVERITY_LABEL) as PolicySeverity[]).map((s) => (
                              <option key={s} value={s}>
                                {SEVERITY_LABEL[s]}
                              </option>
                            ))}
                          </select>
                        )}
                        <select className={`${input} !w-auto`} value={editing.scope} onChange={(e) => setEditing({ ...editing, scope: e.target.value })} aria-label="Applies to">
                          <option value="">All expenses</option>
                          {(accounts.data ?? []).map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.code} {a.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex gap-2">
                        <button className={btn} disabled={update.isPending}>
                          Save
                        </button>
                        <button type="button" className={btnGhost} onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-[13rem] flex-1">
                        <div className="text-sm font-semibold text-slate-800">
                          {p.name}
                          {!p.active && <span className="ml-2 text-xs font-normal text-slate-500">(off)</span>}
                        </div>
                        <div className="text-xs text-slate-500">
                          {summary(p)} · {p.glAccount ? `${p.glAccount.code} ${p.glAccount.name}` : 'All expenses'} · version {p.version}
                        </div>
                      </div>
                      {p.type !== 'APPROVAL_THRESHOLD' && (
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${SEVERITY_BADGE[p.severity]}`}>{SEVERITY_LABEL[p.severity]}</span>
                      )}
                      {canEdit && (
                        <div className="flex items-center gap-2 text-xs">
                          <button
                            className={`${btnGhost} !px-2 !py-1`}
                            onClick={() =>
                              setEditing({
                                p,
                                name: p.name,
                                value: POLICY_TYPES[p.type].unit === 'days' ? String(p.params.days) : toRupeesText(p.params[POLICY_TYPES[p.type].field]),
                                severity: p.severity,
                                scope: p.glAccountId ?? '',
                              })
                            }
                          >
                            Edit
                          </button>
                          <button className={`${btnGhost} !px-2 !py-1`} onClick={() => update.mutate({ id: p.id, patch: { active: !p.active } })}>
                            {p.active ? 'Turn off' : 'Turn on'}
                          </button>
                          <button className={`${btnGhost} !px-2 !py-1`} onClick={() => window.confirm(`Delete "${p.name}"?`) && remove.mutate(p.id)}>
                            Delete
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {formError && <p className="mt-2 text-sm text-rose-600">{formError}</p>}
        </Panel>

        {canEdit && (
          <div className="space-y-5 lg:col-span-2">
            <Panel title="Automatic approval" icon={Zap} tone="amber">
              <p className="mb-3 text-xs text-slate-500">
                Employee receipts require manager approval. Manager receipts are approved automatically after submission checks. Automatic approval can apply to a finance admin?s own expenses within the configured thresholds when no policy requires review. The system can also approve a clean expense from the only active finance admin.
              </p>
              <Notice error={setAuto.error} />
              <label className="flex items-center gap-3 text-sm font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={org.data?.autoApproveEnabled ?? false}
                  disabled={org.isLoading || setAuto.isPending}
                  onChange={(e) => setAuto.mutate(e.target.checked)}
                />
                Approve clean expenses automatically
              </label>
            </Panel>

            <Panel title="Add a rule" icon={Plus} tone="green">
              <Notice error={create.error} />
              <form
                className="space-y-3"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  const param = toParam(type, value);
                  if (param == null) return setFormError('Enter a valid number.');
                  setFormError(null);
                  create.mutate({ params: { [meta.field]: param } });
                }}
              >
                <div>
                  <Label>Name</Label>
                  <input className={input} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} placeholder="e.g. Meals limit" />
                </div>
                <div>
                  <Label>Rule</Label>
                  <select className={input} value={type} onChange={(e) => { setType(e.target.value as PolicyType); setValue(''); }}>
                    {(Object.keys(POLICY_TYPES) as PolicyType[]).map((k) => (
                      <option key={k} value={k}>
                        {POLICY_TYPES[k].label}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-xs text-slate-500">{meta.help}</p>
                </div>
                <div>
                  <Label>{meta.valueLabel}</Label>
                  <input
                    className={input}
                    inputMode="decimal"
                    value={value}
                    onChange={(e) => setValue(meta.unit === 'days' ? e.target.value.replace(/\D/g, '') : formatAmountInput(e.target.value))}
                    required
                    placeholder={meta.unit === 'days' ? 'days' : '0'}
                  />
                </div>
                {type !== 'APPROVAL_THRESHOLD' && (
                  <div>
                    <Label>When broken</Label>
                    <select className={input} value={severity} onChange={(e) => setSeverity(e.target.value as PolicySeverity)}>
                      {(Object.keys(SEVERITY_LABEL) as PolicySeverity[]).map((s) => (
                        <option key={s} value={s}>
                          {SEVERITY_LABEL[s]}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-xs text-slate-500">{SEVERITY_HELP[severity]}</p>
                  </div>
                )}
                <div>
                  <Label>Applies to</Label>
                  <select className={input} value={scope} onChange={(e) => setScope(e.target.value)}>
                    <option value="">All expenses</option>
                    {(accounts.data ?? []).map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} {a.name} (and sub-accounts)
                      </option>
                    ))}
                  </select>
                </div>
                <button className={`${btn} w-full`} disabled={create.isPending}>
                  {create.isPending ? 'Adding…' : 'Add rule'}
                </button>
              </form>
            </Panel>

            <Panel title="Test the rules" icon={FlaskConical} tone="amber">
              <p className="mb-3 text-xs text-slate-500">Try a sample expense. Nothing is saved.</p>
              <form
                className="space-y-3"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  const paise = toPaise(tAmount);
                  if (paise == null) return setFormError('Enter a sample amount.');
                  setFormError(null);
                  test.mutate(paise);
                }}
              >
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label>Amount (₹)</Label>
                    <input className={input} inputMode="decimal" value={tAmount} onChange={(e) => setTAmount(formatAmountInput(e.target.value))} required placeholder="0" aria-label="Sample amount" />
                  </div>
                  <div>
                    <Label>Date</Label>
                    <input className={input} type="date" value={tDate} max={today()} onChange={(e) => setTDate(e.target.value)} required />
                  </div>
                </div>
                <select className={input} value={tAccount} onChange={(e) => setTAccount(e.target.value)} aria-label="Sample account">
                  <option value="">No account</option>
                  {(accounts.data ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} {a.name}
                    </option>
                  ))}
                </select>
                <select className={input} value={tRule} onChange={(e) => setTRule(e.target.value)} aria-label="Which rules">
                  <option value="">All rules that are on</option>
                  {rules.map((p) => (
                    <option key={p.id} value={p.id}>
                      Only: {p.name}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-2 text-sm text-slate-600">
                  <input type="checkbox" checked={tGst} onChange={(e) => setTGst(e.target.checked)} /> The expense has a supplier GSTIN
                </label>
                <button className={`${btnGhost} w-full`} disabled={test.isPending}>
                  {test.isPending ? 'Checking…' : 'Check'}
                </button>
              </form>
              <Notice error={test.error} />
              {result && (
                <div className="mt-3">
                  {result.violations.length === 0 ? (
                    <p className="text-sm text-emerald-700">No rule is broken.</p>
                  ) : (
                    <>
                      {result.blocked && <p className="mb-2 text-sm font-medium text-rose-700">This expense could not be submitted.</p>}
                      <ViolationList items={result.violations} />
                    </>
                  )}
                </div>
              )}
            </Panel>
          </div>
        )}
      </div>
    </>
  );
}
