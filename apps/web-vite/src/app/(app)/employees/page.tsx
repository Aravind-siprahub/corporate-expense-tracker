import { useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Mail, UserPlus, Users, X } from 'lucide-react';
import { api } from '../../_lib/api';
import { ROLE_LABEL, type Role } from '../../_lib/types';
import { Avatar, Loading, Notice, PageHeader, Panel, btn, btnGhost, input, useMe } from '../../_components/Shell';

interface Person {
  id: string;
  name: string;
  email: string;
  role: Role;
  managerId: string | null;
  employeeCode: string | null;
  active: boolean;
}
interface Invite {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
}

const ROLES: Role[] = ['EMPLOYEE', 'MANAGER', 'FINANCE_ADMIN'];

/** Employees have no People screen: send them home (the server also refuses the data). */
export default function PeopleGate() {
  const me = useMe();
  if (me.isLoading) return <Loading />;
  if (me.data?.organization?.role === 'EMPLOYEE') return <Navigate to="/dashboard" replace />;
  return <People />;
}

function People() {
  const qc = useQueryClient();
  const me = useMe();
  const isFinance = me.data?.organization?.role === 'FINANCE_ADMIN';
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('EMPLOYEE');
  const [managerId, setManagerId] = useState('');
  const [fresh, setFresh] = useState<{ email: string; code: string; emailSent: boolean } | null>(null);
  const [copied, setCopied] = useState(false);

  const people = useQuery({ queryKey: ['people'], queryFn: () => api<Person[]>('GET', '/corp/employees') });
  const invites = useQuery({
    queryKey: ['invites'],
    queryFn: () => api<Invite[]>('GET', '/corp/invites'),
    enabled: isFinance,
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['people'] });
    qc.invalidateQueries({ queryKey: ['invites'] });
  };
  const invite = useMutation({
    mutationFn: () =>
      api<{ code: string; email: string; emailSent: boolean }>('POST', '/corp/employees/invite', {
        email,
        role,
        managerId: managerId || null,
      }),
    onSuccess: (r) => {
      setFresh({ email: r.email, code: r.code, emailSent: r.emailSent });
      setCopied(false);
      setEmail('');
      refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api('DELETE', `/corp/invites/${id}`),
    onSuccess: refresh,
  });
  const update = useMutation({
    mutationFn: (v: { id: string; patch: Partial<Pick<Person, 'role' | 'managerId' | 'active'>> }) =>
      api('PATCH', `/corp/employees/${v.id}`, v.patch),
    onSuccess: refresh,
  });

  const list = people.data ?? [];
  const managers = list.filter((p) => p.active && (p.role === 'MANAGER' || p.role === 'FINANCE_ADMIN'));
  const nameOf = (id: string | null) => list.find((p) => p.id === id)?.name ?? '';

  return (
    <>
      <PageHeader title="People" subtitle={isFinance ? 'Everyone in your organisation' : 'You and your direct reports'} />
      <Notice error={people.error ?? update.error ?? revoke.error} />
      {people.isLoading ? (
        <Loading />
      ) : (
        <div className="grid gap-5 lg:grid-cols-5">
          <Panel title="Members" icon={Users} tone="blue" className="lg:col-span-3">
            <ul className="divide-y divide-slate-100">
              {list.map((p) => (
                <li key={p.id} className={`flex flex-wrap items-center gap-3 py-3 ${p.active ? '' : 'opacity-50'}`}>
                  <Avatar name={p.name} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-slate-800">{p.name}</div>
                    <div className="truncate text-xs text-slate-500">
                      {p.email}
                      {p.managerId ? ` · reports to ${nameOf(p.managerId)}` : ''}
                    </div>
                  </div>
                  {isFinance ? (
                    <div className="flex items-center gap-2">
                      <select
                        className={`${input} !w-auto !py-1.5 text-xs`}
                        value={p.role}
                        aria-label={`Role of ${p.name}`}
                        onChange={(e) => update.mutate({ id: p.id, patch: { role: e.target.value as Role } })}
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABEL[r]}
                          </option>
                        ))}
                      </select>
                      <select
                        className={`${input} !w-auto !py-1.5 text-xs`}
                        value={p.managerId ?? ''}
                        aria-label={`Manager of ${p.name}`}
                        onChange={(e) => update.mutate({ id: p.id, patch: { managerId: e.target.value || null } })}
                      >
                        <option value="">No manager</option>
                        {managers
                          .filter((m) => m.id !== p.id)
                          .map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                      </select>
                      <button
                        className={`${btnGhost} !px-2 !py-1.5 text-xs`}
                        onClick={() => update.mutate({ id: p.id, patch: { active: !p.active } })}
                      >
                        {p.active ? 'Deactivate' : 'Activate'}
                      </button>
                    </div>
                  ) : (
                    <span className="text-xs text-slate-500">{ROLE_LABEL[p.role]}</span>
                  )}
                </li>
              ))}
            </ul>
          </Panel>

          {isFinance && (
            <div className="space-y-5 lg:col-span-2">
              <Panel title="Invite someone" icon={UserPlus} tone="green">
                <Notice error={invite.error} />
                <form
                  className="space-y-3"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    invite.mutate();
                  }}
                >
                  <input
                    className={input}
                    type="email"
                    placeholder="name@company.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                  <select className={input} value={role} onChange={(e) => setRole(e.target.value as Role)}>
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABEL[r]}
                      </option>
                    ))}
                  </select>
                  <select className={input} value={managerId} onChange={(e) => setManagerId(e.target.value)}>
                    <option value="">No manager</option>
                    {managers.map((m) => (
                      <option key={m.id} value={m.id}>
                        Reports to {m.name}
                      </option>
                    ))}
                  </select>
                  <button className={`${btn} w-full`} disabled={invite.isPending}>
                    <Mail size={16} /> {invite.isPending ? 'Sending…' : 'Send invite'}
                  </button>
                </form>
                {fresh && (
                  <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm">
                    <p className="text-emerald-800">
                      {fresh.emailSent ? `Invite emailed to ${fresh.email}.` : `Email not sent. Pass this code to ${fresh.email}:`}
                    </p>
                    <div className="mt-2 flex items-center gap-2">
                      <code className="rounded bg-white px-2 py-1 font-mono text-base tracking-widest">{fresh.code}</code>
                      <button
                        type="button"
                        className={`${btnGhost} !px-2 !py-1 text-xs`}
                        onClick={() => {
                          void navigator.clipboard?.writeText(fresh.code);
                          setCopied(true);
                        }}
                      >
                        <Copy size={14} /> {copied ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <p className="mt-2 text-xs text-slate-500">Shown once. It cannot be read back later.</p>
                  </div>
                )}
              </Panel>

              {(invites.data?.length ?? 0) > 0 && (
                <Panel title="Pending invites" icon={Mail} tone="amber">
                  <ul className="divide-y divide-slate-100">
                    {invites.data!.map((i) => (
                      <li key={i.id} className="flex items-center gap-2 py-2 text-sm">
                        <span className="min-w-0 flex-1 truncate">
                          {i.email} <span className="text-xs text-slate-400">({ROLE_LABEL[i.role]})</span>
                        </span>
                        <button
                          className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-rose-600"
                          aria-label={`Revoke invite for ${i.email}`}
                          onClick={() => revoke.mutate(i.id)}
                        >
                          <X size={16} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </Panel>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
