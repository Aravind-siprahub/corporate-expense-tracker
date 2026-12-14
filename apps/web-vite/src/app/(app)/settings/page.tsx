import { useNavigate } from 'react-router-dom';
import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Check, Copy, Eye, EyeOff, LogOut, MessageSquare, Trash2, User } from 'lucide-react';
import { api, setToken } from '../../_lib/api';
import { Label, Loading, Notice, PageHeader, Panel, btn, btnGhost, input, useMe } from '../../_components/Shell';
import { SettingsArt } from '../../_components/Illustrations';
import { InstallPanel } from '../../_components/InstallApp';

function PasswordField({
  value,
  onChange,
  placeholder,
  minLength,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  minLength?: number;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input
        className={`${input} !pr-11`}
        type={show ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        minLength={minLength}
      />
      <button
        type="button"
        aria-label={show ? 'Hide password' : 'Show password'}
        onClick={() => setShow(!show)}
        className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 hover:text-slate-600"
      >
        {show ? <EyeOff size={17} /> : <Eye size={17} />}
      </button>
    </div>
  );
}

interface Retention {
  receiptRetentionDays: number | null;
  chatRetentionDays: number | null;
  minDays: number;
  maxDays: number;
}

/** Finance admin: how long receipt files and chat message contents are kept. Empty means keep. */
function RetentionPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['retention'], queryFn: () => api<Retention>('GET', '/corp/organization/retention') });
  const [receipts, setReceipts] = useState('');
  const [chat, setChat] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!q.data) return;
    setReceipts(q.data.receiptRetentionDays?.toString() ?? '');
    setChat(q.data.chatRetentionDays?.toString() ?? '');
  }, [q.data]);
  const toDays = (v: string) => (v.trim() === '' ? null : Number(v));
  const save = useMutation({
    mutationFn: () => api('PATCH', '/corp/organization/retention', { receiptRetentionDays: toDays(receipts), chatRetentionDays: toDays(chat) }),
    onSuccess: () => {
      setSaved(true);
      qc.invalidateQueries({ queryKey: ['retention'] });
    },
  });
  return (
    <Panel title="Keeping receipts and messages" icon={Archive} tone="slate">
      <Notice error={save.error} />
      {saved && <Notice tone="success"><span className="flex items-center gap-2"><Check size={16} /> Saved.</span></Notice>}
      <p className="mb-3 text-xs text-slate-500">
        Leave a box empty to keep everything. Otherwise receipt files are removed after that many days once their expense is finished, and chat messages lose their text. The expense records and audit history are never removed.
      </p>
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e: FormEvent) => { e.preventDefault(); setSaved(false); save.mutate(); }}>
        <div>
          <Label>Keep receipt files for (days)</Label>
          <input className={input} type="number" min={q.data?.minDays ?? 30} max={q.data?.maxDays ?? 3650} value={receipts} onChange={(e) => setReceipts(e.target.value)} placeholder="Keep" />
        </div>
        <div>
          <Label>Keep chat message text for (days)</Label>
          <input className={input} type="number" min={q.data?.minDays ?? 30} max={q.data?.maxDays ?? 3650} value={chat} onChange={(e) => setChat(e.target.value)} placeholder="Keep" />
        </div>
        <div className="sm:col-span-2">
          <button className={btn} disabled={save.isPending || q.isLoading}>{save.isPending ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Panel>
  );
}

type ChatChannel = 'SLACK' | 'EMAIL';
interface LinkedChannel {
  id: string;
  channel: string;
  /** Only the last 4 characters are ever sent by the server. */
  account: string;
  verifiedAt: string | null;
  /** Set up by the administrator (POC demo number): shown as connected, with no Disconnect. */
  managed?: boolean;
}
interface IssuedCode {
  code: string;
  expiresAt: string;
  /** Present for WhatsApp: the company number and a link that opens WhatsApp with the message already typed. */
  whatsapp?: { number: string | null; url: string | null; message: string };
}

const CHANNELS: { key: ChatChannel; label: string; how: string }[] = [
  { key: 'SLACK', label: 'Slack', how: 'Send the code as a direct message to the Expense Tracker app in Slack.' },
  { key: 'EMAIL', label: 'Email', how: 'Email the code (as the subject or the first line) to the company expenses mailbox from the address you want to link.' },
];
const channelLabel = (c: string) => (c === 'WHATSAPP' ? 'WhatsApp' : (CHANNELS.find((x) => x.key === c)?.label ?? c));
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/**
 * WhatsApp: connected or not, connect with a one-time code, open WhatsApp with the message already typed, disconnect.
 * The employee needs no Meta account and no token: the server holds those and only shows the company number.
 */
function WhatsAppCard() {
  const qc = useQueryClient();
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const expired = issued ? new Date(issued.expiresAt).getTime() <= now : false;

  // While a code is waiting to be used, look every few seconds so the screen turns to "Connected" by itself.
  const channels = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<LinkedChannel[]>('GET', '/corp/channels'),
    refetchInterval: (q) => (issued && !expired && !q.state.data?.some((c) => c.channel === 'WHATSAPP') ? 3000 : false),
  });
  const wa = channels.data?.find((c) => c.channel === 'WHATSAPP');
  // A code was issued here and the number is now linked: the link just happened.
  const justConnected = Boolean(wa && issued);

  useEffect(() => {
    if (!issued) return;
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, [issued]);

  const connect = useMutation({
    mutationFn: () => api<IssuedCode>('POST', '/corp/channels/link-code', { channel: 'WHATSAPP' }),
    onSuccess: (r) => {
      setIssued(r);
      setCopied(false);
      setNow(Date.now());
    },
  });
  const disconnect = useMutation({
    mutationFn: (id: string) => api('DELETE', `/corp/channels/${id}`),
    onSuccess: () => {
      setIssued(null);
      qc.invalidateQueries({ queryKey: ['channels'] });
    },
  });

  const copy = async () => {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.code);
      setCopied(true);
    } catch {
      /* the code is on screen; the person can type it */
    }
  };

  return (
    <div className="mb-5 rounded-2xl border border-slate-200 p-4" aria-label="WhatsApp connection">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-slate-900">WhatsApp</p>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${wa ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
          {channels.isLoading ? 'Checking…' : wa ? 'Connected' : 'Not connected'}
        </span>
      </div>
      <Notice error={connect.error ?? disconnect.error ?? channels.error} />
      {justConnected && wa && <Notice tone="success">WhatsApp is connected. Send a receipt photo or describe an expense in WhatsApp to try it.</Notice>}

      {wa ? (
        <div className="mt-3 flex items-center justify-between gap-3">
          <p className="text-sm text-slate-600">
            Connected number: <span className="font-mono font-medium text-slate-800">{wa.account}</span>
          </p>
          {wa.managed ? (
            <span className="text-xs text-slate-500">Set up by your administrator</span>
          ) : (
            <button
              type="button"
              className={btnGhost}
              disabled={disconnect.isPending}
              onClick={() => {
                if (window.confirm(`Disconnect WhatsApp ${wa.account}? Messages from it will stop being accepted. You can connect it again later.`)) disconnect.mutate(wa.id);
              }}
            >
              <Trash2 size={16} /> {disconnect.isPending ? 'Disconnecting…' : 'Disconnect WhatsApp'}
            </button>
          )}
        </div>
      ) : (
        <div className="mt-3">
          <p className="text-xs text-slate-500">
            Send receipt photos, PDFs or a short description of an expense to the company WhatsApp number. Nothing is submitted until you confirm it.
          </p>
          {!issued || expired ? (
            <div className="mt-3">
              {issued && expired && <Notice tone="warn">That code expired. Get a new one and send it within 15 minutes.</Notice>}
              <button type="button" className={btn} disabled={connect.isPending} onClick={() => connect.mutate()}>
                <MessageSquare size={16} /> {connect.isPending ? 'Creating code…' : 'Connect WhatsApp'}
              </button>
            </div>
          ) : (
            <div className="mt-3 rounded-xl border border-teal-200 bg-teal-50 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="font-mono text-2xl font-semibold tracking-widest text-teal-800" aria-label="Your one-time code">
                  {issued.code}
                </p>
                <button type="button" className={btnGhost} onClick={copy}>
                  {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <ol className="mt-3 list-decimal space-y-1 pl-5 text-xs text-slate-700">
                {issued.whatsapp?.url ? (
                  <>
                    <li>Open WhatsApp with the button below. Your code is already typed in the message.</li>
                    <li>Press Send, from the phone number you want to connect.</li>
                  </>
                ) : (
                  <li>
                    Send this code in a WhatsApp message{issued.whatsapp?.number ? ` to ${issued.whatsapp.number}` : ' to the company WhatsApp number'}, from the phone number you want to connect.
                  </li>
                )}
                <li>Wait for the reply saying it is linked. This screen updates by itself.</li>
              </ol>
              {issued.whatsapp?.url && (
                <a href={issued.whatsapp.url} target="_blank" rel="noopener noreferrer" className={`${btn} mt-3 inline-flex`}>
                  <MessageSquare size={16} /> Open WhatsApp{issued.whatsapp.number ? ` (${issued.whatsapp.number})` : ''}
                </a>
              )}
              <p className="mt-3 text-xs text-slate-500">The code works once and expires at {fmtTime(issued.expiresAt)} (15 minutes).</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Link a Slack account or email address, so receipts and expenses can be sent from there too. WhatsApp has its own card above. */
function ChannelsPanel() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<ChatChannel>('SLACK');
  const [issued, setIssued] = useState<{ channel: ChatChannel; code: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const linked = useQuery({ queryKey: ['channels'], queryFn: () => api<LinkedChannel[]>('GET', '/corp/channels') });
  const others = linked.data?.filter((c) => c.channel !== 'WHATSAPP');

  const makeCode = useMutation({
    mutationFn: (channel: ChatChannel) => api<{ code: string; expiresAt: string }>('POST', '/corp/channels/link-code', { channel }),
    onSuccess: (r, channel) => {
      setIssued({ channel, code: r.code, expiresAt: r.expiresAt });
      setCopied(false);
    },
  });
  const unlink = useMutation({
    mutationFn: (id: string) => api('DELETE', `/corp/channels/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['channels'] }),
  });

  const copy = async () => {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.code);
      setCopied(true);
    } catch {
      /* the code is on screen; the person can type it */
    }
  };
  const current = CHANNELS.find((c) => c.key === selected)!;

  return (
    <Panel title="Connected messaging channels" icon={MessageSquare} tone="teal">
      <p className="mb-3 text-xs text-slate-500">
        Connect WhatsApp, Slack or email to submit receipt photos and expenses from chat. Nothing is submitted until you confirm it.
      </p>
      <WhatsAppCard />

      <Notice error={makeCode.error ?? unlink.error} />
      <div className="mb-4 space-y-2">
        {others?.map((l) => (
          <div key={l.id} className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2">
            <div>
              <p className="text-sm font-medium text-slate-800">{channelLabel(l.channel)}</p>
              <p className="text-xs text-slate-500">{l.account}</p>
            </div>
            <button
              type="button"
              className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
              aria-label={`Unlink ${channelLabel(l.channel)} ${l.account}`}
              disabled={unlink.isPending}
              onClick={() => {
                if (window.confirm(`Unlink ${channelLabel(l.channel)} ${l.account}? You can link it again later.`)) unlink.mutate(l.id);
              }}
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
      </div>

      <Label>Link Slack or email</Label>
      <div className="mb-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Channel">
        {CHANNELS.map((c) => (
          <button
            key={c.key}
            type="button"
            role="radio"
            aria-checked={selected === c.key}
            onClick={() => {
              setSelected(c.key);
              setIssued(null);
            }}
            className={`rounded-full border px-4 py-1.5 text-sm ${selected === c.key ? 'border-teal-600 bg-teal-50 font-medium text-teal-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
          >
            {c.label}
          </button>
        ))}
      </div>
      <button type="button" className={btn} disabled={makeCode.isPending} onClick={() => makeCode.mutate(selected)}>
        {makeCode.isPending ? 'Creating…' : `Get a ${current.label} link code`}
      </button>

      {issued && issued.channel === selected && (
        <div className="mt-4 rounded-xl border border-teal-200 bg-teal-50 p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="font-mono text-2xl font-semibold tracking-widest text-teal-800">{issued.code}</p>
            <button type="button" className={btnGhost} onClick={copy}>
              {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-600">
            {current.how} It works once and expires at {fmtTime(issued.expiresAt)} (15 minutes). Then refresh this page to see the linked account.
          </p>
        </div>
      )}
    </Panel>
  );
}

export default function Settings() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const isAdmin = me.data?.organization?.role === 'FINANCE_ADMIN';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [orgName, setOrgName] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!me.data) return;
    setName(me.data.user.name);
    setEmail(me.data.user.email);
    setOrgName(me.data.organization?.name ?? '');
  }, [me.data]);

  const save = useMutation({
    mutationFn: async () => {
      await api('PATCH', '/me', {
        name,
        email,
        ...(newPassword ? { currentPassword, newPassword } : {}),
      });
      if (isAdmin && orgName && orgName !== me.data?.organization?.name) {
        await api('PATCH', '/corp/organization', { name: orgName });
      }
    },
    onSuccess: () => {
      setSaved(true);
      setCurrentPassword('');
      setNewPassword('');
      qc.invalidateQueries({ queryKey: ['me'] });
      qc.invalidateQueries({ queryKey: ['organization'] });
    },
  });

  const logout = () => {
    setToken(null);
    qc.clear();
    navigate('/login', { replace: true });
  };

  if (me.isLoading) return <Loading />;

  return (
    <>
      <PageHeader title="Settings" subtitle="Profile and preferences" />
      <div className="grid gap-5 lg:grid-cols-5">
        <Panel title="Profile Information" icon={User} tone="blue" className="lg:col-span-3">
          <Notice error={save.error} />
          {saved && (
            <Notice tone="success">
              <span className="flex items-center gap-2"><Check size={16} /> Saved.</span>
            </Notice>
          )}
          <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); setSaved(false); save.mutate(); }}>
            <div>
              <Label>Name</Label>
              <input className={input} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} />
            </div>
            <div>
              <Label>Email</Label>
              <input className={input} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div>
              <Label>Organisation name{isAdmin ? '' : ' (finance admin only)'}</Label>
              <input className={input} value={orgName} onChange={(e) => setOrgName(e.target.value)} disabled={!isAdmin} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label>Current password</Label>
                <PasswordField value={currentPassword} onChange={setCurrentPassword} />
              </div>
              <div>
                <Label>New password</Label>
                <PasswordField value={newPassword} onChange={setNewPassword} placeholder="Leave empty to keep" minLength={8} />
              </div>
            </div>
            <div className="flex gap-3 pt-1">
              <button className={`${btn} flex-1`} disabled={save.isPending}>
                <Check size={16} /> {save.isPending ? 'Saving…' : 'Save Changes'}
              </button>
              <button type="button" className={`${btnGhost} flex-1`} onClick={logout}>
                <LogOut size={16} /> Log Out
              </button>
            </div>
          </form>
        </Panel>
        <div className="hidden items-center justify-center lg:col-span-2 lg:flex">
          <SettingsArt className="h-56 w-72" />
        </div>
      </div>

      {isAdmin && (
        <div className="mt-5 lg:max-w-[60%]">
          <RetentionPanel />
        </div>
      )}

      <div className="mt-5 lg:max-w-[60%]">
        <ChannelsPanel />
      </div>

      <div className="mt-5 lg:max-w-[60%]">
        <InstallPanel />
      </div>

    </>
  );
}
