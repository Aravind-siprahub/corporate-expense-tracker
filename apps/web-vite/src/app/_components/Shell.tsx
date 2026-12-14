import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, BookOpen, CheckSquare, House, ShieldCheck, FlaskConical, LayoutDashboard, Loader2, LogOut, Receipt, Settings, Users, type LucideIcon } from 'lucide-react';
import { api, getToken, setToken } from '../_lib/api';
import { ROLE_LABEL, type Me, type Role } from '../_lib/types';
import { Avatar, Loading, Notice, Panel, btn, btnGhost, input, type Tone } from './ui';
import { InstallBanner } from './InstallApp';

// Everything the pages import from here lives in ui.tsx; re-exported so imports stay short.
export * from './ui';

const nav: { href: string; label: string; icon: LucideIcon; tone: Tone; roles?: Role[] }[] = [
  { href: '/dashboard', label: 'Home', icon: LayoutDashboard, tone: 'blue' },
  { href: '/expenses', label: 'Expenses', icon: Receipt, tone: 'purple' },
  { href: '/approvals', label: 'Approvals', icon: CheckSquare, tone: 'green', roles: ['MANAGER', 'FINANCE_ADMIN'] },
  { href: '/reimbursements', label: 'Payouts', icon: Banknote, tone: 'teal' },
  { href: '/accounts', label: 'Accounts', icon: BookOpen, tone: 'amber', roles: ['FINANCE_ADMIN'] },
  { href: '/policies', label: 'Policies', icon: ShieldCheck, tone: 'teal', roles: ['MANAGER', 'FINANCE_ADMIN'] },
  { href: '/employees', label: 'People', icon: Users, tone: 'purple', roles: ['MANAGER', 'FINANCE_ADMIN'] },
  { href: '/settings', label: 'Settings', icon: Settings, tone: 'slate' },
];

// Developer tool, hidden from normal navigation: shown only when the server has the simulator on AND VITE_SHOW_DEV_TOOLS=true.
// (The page is still reachable at /test-chat when the simulator is on.)
const testChatNav = { href: '/test-chat', label: 'Test chat', icon: FlaskConical, tone: 'amber' as Tone } as (typeof nav)[number];

const ICON_COLOR: Record<Tone, string> = {
  blue: 'text-blue-500',
  green: 'text-emerald-500',
  red: 'text-rose-500',
  amber: 'text-amber-500',
  purple: 'text-violet-500',
  teal: 'text-teal-500',
  slate: 'text-slate-400',
};

export const useMe = () =>
  useQuery({ queryKey: ['me'], queryFn: () => api<Me>('GET', '/me'), retry: false });

/** Shown to a signed-in user who is not in an organisation yet: there is no self-service company sign-up. */
function Onboarding({ name }: { name: string }) {
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const join = useMutation({
    // The one-click email link passes a long token; typing the short verification code sends `code`.
    mutationFn: (token?: string) =>
      api('POST', '/corp/invites/accept', token ? { token: token.trim() } : { code: code.trim() }),
    onSuccess: () => qc.invalidateQueries(),
  });

  // An invite opened from the email link was saved by /join: accept it right away.
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem('corp_invite');
      if (saved) {
        sessionStorage.removeItem('corp_invite');
        setCode(saved);
        join.mutate(saved);
      }
    } catch {
      /* storage unavailable */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="mx-auto max-w-md space-y-4 pt-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Welcome, {name}</h1>
        <p className="mt-1 text-sm text-slate-500">
          Join your organisation with the verification code from your invite email. Your finance team sends the invite.
        </p>
      </div>
      <Panel title="Join with a verification code" icon={House} tone="green">
        <Notice error={join.error} />
        <form
          className="space-y-3"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            join.mutate(undefined);
          }}
        >
          <input
            className={`${input} text-center font-mono text-lg uppercase tracking-[0.3em]`}
            placeholder="ABCD-2345"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            maxLength={20}
            autoComplete="off"
            required
          />
          <p className="text-xs text-slate-500">
            Use the 8-character code from the email, and sign in with the same email address the invite was sent to.
          </p>
          <button className={`${btn} w-full`} disabled={join.isPending || code.trim().length < 6}>
            {join.isPending ? 'Checking…' : 'Join organisation'}
          </button>
        </form>
      </Panel>
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = useLocation().pathname;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [ready, setReady] = useState(false);
  const [coldStart, setColdStart] = useState(false);
  const me = useMe();
  // How many expenses wait for this person's decision (shown as a badge on Approvals).
  const role = me.data?.organization?.role;
  const waiting = useQuery({
    queryKey: ['approvals', 'count'],
    queryFn: () => api<{ total: number }>('GET', '/corp/approvals?limit=1'),
    enabled: role === 'MANAGER' || role === 'FINANCE_ADMIN',
    refetchInterval: 30_000,
  });
  const waitingCount = waiting.data?.total ?? 0;
  const sim = useQuery({
    queryKey: ['sim-status'],
    queryFn: () => api<{ enabled: boolean }>('GET', '/corp/simulator/status'),
    enabled: Boolean(me.data?.organization),
    retry: false,
    staleTime: 5 * 60_000,
  });
  const simEnabled = sim.data?.enabled === true;

  useEffect(() => {
    const handler = (e: Event) => {
      const custom = e as CustomEvent<{ active: boolean }>;
      setColdStart(!!custom.detail?.active);
    };
    window.addEventListener('fet:coldstart', handler);
    return () => window.removeEventListener('fet:coldstart', handler);
  }, []);

  useEffect(() => {
    if (!getToken()) navigate('/login', { replace: true });
    else setReady(true);
  }, [navigate]);

  const logout = () => {
    setToken(null);
    try {
      sessionStorage.removeItem('corp_invite');
    } catch {
      /* storage unavailable */
    }
    qc.clear();
    navigate('/login', { replace: true });
  };

  if (!ready || me.isLoading) return <Loading />;
  if (me.error || !me.data) {
    return (
      <div className="mx-auto max-w-sm pt-20 text-center">
        <Notice error={me.error} />
        <button className={btnGhost} onClick={logout}>
          Back to login
        </button>
      </div>
    );
  }

  const active = (href: string) => path === href || path.startsWith(href + '/');
  const { user, organization } = me.data;
  const roleLabel = organization ? ROLE_LABEL[organization.role] : '';
  const visibleNav = [...nav, ...(simEnabled && import.meta.env.VITE_SHOW_DEV_TOOLS === 'true' ? [testChatNav] : [])].filter((n) => !n.roles || (organization && n.roles.includes(organization.role)));

  return (
    <div className="min-h-screen md:flex">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-slate-200/70 bg-white/80 backdrop-blur md:flex">
        <div className="flex items-center gap-3 px-5 pb-4 pt-6">
          <img src="/logo-mark.png" alt="" width={40} height={40} className="h-10 w-10 shrink-0" />
          <div className="min-w-0">
            <div className="truncate text-[17px] font-bold leading-5 text-primary-800">Expense Tracker</div>
            <div className="truncate text-xs text-slate-500">{organization?.name ?? 'No organisation yet'}</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 px-3 py-2">
          {organization &&
            visibleNav.map((n) => {
              const on = active(n.href);
              return (
                <Link
                  key={n.href}
                  to={n.href}
                  className={`flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                    on
                      ? 'bg-primary-600 text-white shadow-nav'
                      : 'text-slate-600 hover:bg-primary-50 hover:text-slate-900'
                  }`}
                >
                  <n.icon size={19} className={on ? 'text-white' : ICON_COLOR[n.tone]} />
                  {n.label}
                  {n.href === '/approvals' && waitingCount > 0 && (
                    <span className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${on ? 'bg-white text-primary-700' : 'bg-primary-600 text-white'}`}>{waitingCount}</span>
                  )}
                </Link>
              );
            })}
        </nav>

        <div className="m-3 flex items-center gap-3 rounded-2xl border border-slate-200/70 bg-white p-3 shadow-card">
          <Avatar name={user.name} size={38} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-slate-800">{user.name}</div>
            <div className="truncate text-xs text-slate-500">{organization ? roleLabel : 'No organisation'}</div>
          </div>
          <button
            onClick={logout}
            title="Log out"
            aria-label="Log out"
            className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <LogOut size={18} />
          </button>
        </div>
      </aside>

      <main className="min-w-0 flex-1 px-4 pb-28 pt-6 md:px-8 md:pb-10 md:pt-8">
        <div className="mx-auto max-w-6xl">
          {coldStart && (
            <div className="mb-4 flex items-center justify-center gap-2 rounded-xl border border-primary-200 bg-primary-50 px-4 py-2.5 text-sm text-primary-800 shadow-sm animate-pulse">
              <Loader2 size={16} className="animate-spin text-primary-600" />
              <span>Connecting to your account. This may take a moment.</span>
            </div>
          )}
          {organization && <InstallBanner />}
          {organization ? children : <Onboarding name={user.name} />}
        </div>
      </main>

      {/* Mobile bottom navigation */}
      {organization && (
        <nav
          className="fixed inset-x-0 bottom-0 z-20 flex items-end justify-around border-t border-slate-200/70 bg-white/95 px-2 pt-1.5 backdrop-blur md:hidden"
          // Keeps the bar above the home indicator on phones when the app is installed.
          style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}
        >
          {visibleNav.map((n) => (
            <MobileTab key={n.href} href={n.href} label={n.label} icon={n.icon} on={active(n.href)} badge={n.href === '/approvals' ? waitingCount : 0} />
          ))}
        </nav>
      )}
    </div>
  );
}

function MobileTab({ href, label, icon: Icon, on, badge = 0 }: { href: string; label: string; icon: LucideIcon; on: boolean; badge?: number }) {
  return (
    <Link to={href} className={`relative flex min-w-0 flex-1 flex-col items-center gap-0.5 py-1 text-[10px] ${on ? 'font-semibold text-primary-700' : 'text-slate-500'}`}>
      <span className="relative">
        <Icon size={21} />
        {badge > 0 && (
          <span className="absolute -right-2.5 -top-1.5 min-w-[16px] rounded-full bg-primary-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">{badge}</span>
        )}
      </span>
      <span className="max-w-full truncate">{label}</span>
    </Link>
  );
}
