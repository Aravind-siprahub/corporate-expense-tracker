import { useNavigate } from 'react-router-dom';
import { useEffect, useState, type FormEvent } from 'react';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  Archive,
  Building2,
  Check,
  Copy,
  Eye,
  EyeOff,
  LogOut,
  MessageSquare,
  Trash2,
  User,
} from 'lucide-react';
import {
  settingsOrganisationInput,
  settingsProfileInput,
} from '@repo/validators';
import { api, setToken } from '../../_lib/api';
import {
  Label,
  Loading,
  Notice,
  PageHeader,
  Panel,
  btn,
  btnGhost,
  input,
  useMe,
} from '../../_components/Shell';
import { InstallPanel } from '../../_components/InstallApp';

function PasswordField({
  id,
  autoComplete,
  value,
  onChange,
  placeholder,
  minLength,
}: {
  id: string;
  autoComplete: 'current-password' | 'new-password';
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  minLength?: number;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input
        id={id}
        autoComplete={autoComplete}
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
        aria-pressed={show}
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
  const q = useQuery({
    queryKey: ['retention'],
    queryFn: () => api<Retention>('GET', '/corp/organization/retention'),
  });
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
    mutationFn: () =>
      api('PATCH', '/corp/organization/retention', {
        receiptRetentionDays: toDays(receipts),
        chatRetentionDays: toDays(chat),
      }),
    onSuccess: () => {
      setSaved(true);
      qc.invalidateQueries({ queryKey: ['retention'] });
    },
  });
  return (
    <Panel title="Keeping receipts and messages" icon={Archive} tone="slate">
      <Notice error={save.error} />
      {saved && (
        <Notice tone="success">
          <span className="flex items-center gap-2">
            <Check size={16} /> Saved.
          </span>
        </Notice>
      )}
      <p className="mb-3 text-xs text-slate-500">
        Leave a box empty to keep everything. Otherwise receipt files are
        removed after that many days once their expense is finished, and chat
        messages lose their text. The expense records and audit history are
        never removed.
      </p>
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setSaved(false);
          save.mutate();
        }}
      >
        <div>
          <Label>Keep receipt files for (days)</Label>
          <input
            className={input}
            type="number"
            min={q.data?.minDays ?? 30}
            max={q.data?.maxDays ?? 3650}
            value={receipts}
            onChange={(e) => setReceipts(e.target.value)}
            placeholder="Keep"
          />
        </div>
        <div>
          <Label>Keep chat message text for (days)</Label>
          <input
            className={input}
            type="number"
            min={q.data?.minDays ?? 30}
            max={q.data?.maxDays ?? 3650}
            value={chat}
            onChange={(e) => setChat(e.target.value)}
            placeholder="Keep"
          />
        </div>
        <div className="sm:col-span-2">
          <button className={btn} disabled={save.isPending || q.isLoading}>
            {save.isPending ? 'Saving…' : 'Save'}
          </button>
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
interface ChannelSettings {
  accounts: LinkedChannel[];
  available: Record<'WHATSAPP' | 'SLACK' | 'EMAIL', boolean>;
}
interface IssuedCode {
  code: string;
  expiresAt: string;
  /** Present for WhatsApp: the company number and a link that opens WhatsApp with the message already typed. */
  whatsapp?: { number: string | null; url: string | null; message: string };
}

const CHANNELS: { key: ChatChannel; label: string; how: string }[] = [
  {
    key: 'SLACK',
    label: 'Slack',
    how: 'Send the code as a direct message to the Expense Tracker app in Slack.',
  },
  {
    key: 'EMAIL',
    label: 'Email',
    how: 'Email the code (as the subject or the first line) to the company expenses mailbox from the address you want to link.',
  },
];
const channelLabel = (c: string) =>
  c === 'WHATSAPP'
    ? 'WhatsApp'
    : (CHANNELS.find((x) => x.key === c)?.label ?? c);
const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/**
 * WhatsApp: connected or not, connect with a one-time code, open WhatsApp with the message already typed, disconnect.
 * The employee needs no Meta account and no token: the server holds those and only shows the company number.
 */
function WhatsAppCard({
  channels,
}: {
  channels: UseQueryResult<ChannelSettings>;
}) {
  const qc = useQueryClient();
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const expired = issued ? new Date(issued.expiresAt).getTime() <= now : false;

  const wa = channels.data?.accounts?.find((c) => c.channel === 'WHATSAPP');
  const available = channels.data?.available?.WHATSAPP;
  const { refetch } = channels;
  // A code was issued here and the number is now linked: the link just happened.
  const justConnected = Boolean(wa && issued);

  useEffect(() => {
    if (!issued || expired || wa) return;
    const id = setInterval(() => {
      setNow(Date.now());
      void refetch();
    }, 4000);
    return () => clearInterval(id);
  }, [issued, expired, wa, refetch]);

  const connect = useMutation({
    mutationFn: () =>
      api<IssuedCode>('POST', '/corp/channels/link-code', {
        channel: 'WHATSAPP',
      }),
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
    <div
      className="mb-5 rounded-2xl border border-slate-200 p-4"
      aria-label="WhatsApp connection"
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-slate-900">WhatsApp</p>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${wa ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}
        >
          {channels.isLoading
            ? 'Checking…'
            : available === false
              ? 'Not configured'
              : wa
                ? 'Connected'
                : !available
                  ? 'Status unavailable'
                  : 'Not connected'}
        </span>
      </div>
      <Notice error={connect.error ?? disconnect.error} />
      {justConnected && wa && (
        <Notice tone="success">
          WhatsApp is connected. Send a receipt photo or describe an expense in
          WhatsApp to try it.
        </Notice>
      )}

      {wa ? (
        <div className="mt-3 flex items-center justify-between gap-3">
          <p className="text-sm text-slate-600">
            Connected number:{' '}
            <span className="font-mono font-medium text-slate-800">
              {wa.account}
            </span>
          </p>
          {wa.managed ? (
            <span className="text-xs text-slate-500">
              Set up by your administrator
            </span>
          ) : (
            <button
              type="button"
              className={btnGhost}
              disabled={disconnect.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    `Disconnect WhatsApp ${wa.account}? Messages from it will stop being accepted. You can connect it again later.`
                  )
                )
                  disconnect.mutate(wa.id);
              }}
            >
              <Trash2 size={16} />{' '}
              {disconnect.isPending ? 'Disconnecting…' : 'Disconnect WhatsApp'}
            </button>
          )}
        </div>
      ) : (
        <div className="mt-3">
          <p className="text-xs text-slate-500">
            Send receipt photos, PDFs or a short description of an expense to
            the company WhatsApp number. Nothing is submitted until you confirm
            it.
          </p>
          {!issued || expired ? (
            <div className="mt-3">
              {issued && expired && (
                <Notice tone="warn">
                  That code expired. Get a new one and send it within 15
                  minutes.
                </Notice>
              )}
              <button
                type="button"
                className={btn}
                disabled={connect.isPending || !available}
                onClick={() => connect.mutate()}
              >
                <MessageSquare size={16} />{' '}
                {connect.isPending ? 'Creating code…' : 'Connect WhatsApp'}
              </button>
            </div>
          ) : (
            <div className="mt-3 rounded-xl border border-teal-200 bg-teal-50 p-4">
              <div className="flex items-center justify-between gap-3">
                <p
                  className="font-mono text-2xl font-semibold tracking-widest text-teal-800"
                  aria-label="Your one-time code"
                >
                  {issued.code}
                </p>
                <button type="button" className={btnGhost} onClick={copy}>
                  {copied ? <Check size={16} /> : <Copy size={16} />}{' '}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <ol className="mt-3 list-decimal space-y-1 pl-5 text-xs text-slate-700">
                {issued.whatsapp?.url ? (
                  <>
                    <li>
                      Open WhatsApp with the button below. Your code is already
                      typed in the message.
                    </li>
                    <li>
                      Press Send, from the phone number you want to connect.
                    </li>
                  </>
                ) : (
                  <li>
                    Send this code in a WhatsApp message
                    {issued.whatsapp?.number
                      ? ` to ${issued.whatsapp.number}`
                      : ' to the company WhatsApp number'}
                    , from the phone number you want to connect.
                  </li>
                )}
                <li>
                  Wait for the reply saying it is linked. This screen updates by
                  itself.
                </li>
              </ol>
              {issued.whatsapp?.url && (
                <a
                  href={issued.whatsapp.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`${btn} mt-3 inline-flex`}
                >
                  <MessageSquare size={16} /> Open WhatsApp
                  {issued.whatsapp.number ? ` (${issued.whatsapp.number})` : ''}
                </a>
              )}
              <p className="mt-3 text-xs text-slate-500">
                The code works once and expires at {fmtTime(issued.expiresAt)}{' '}
                (15 minutes).
              </p>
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
  const [issued, setIssued] = useState<{
    channel: ChatChannel;
    code: string;
    expiresAt: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [expiredCode, setExpiredCode] = useState<string | null>(null);
  const linked = useQuery({
    queryKey: ['channels', 'settings'],
    queryFn: () =>
      api<ChannelSettings>('GET', '/corp/channels?includeAvailability=true'),
    refetchInterval: (q) =>
      issued &&
      Date.parse(issued.expiresAt) > Date.now() &&
      !q.state.data?.accounts?.some((c) => c.channel === issued.channel)
        ? 4000
        : false,
  });
  const others = linked.data?.accounts?.filter(
    (c) => c.channel === 'SLACK' || c.channel === 'EMAIL'
  );
  const linkedCode =
    issued && others?.some((c) => c.channel === issued.channel);
  useEffect(() => {
    if (!issued) return;
    const timer = setTimeout(
      () => setExpiredCode(issued.code),
      Math.max(0, Date.parse(issued.expiresAt) - Date.now())
    );
    return () => clearTimeout(timer);
  }, [issued]);

  const makeCode = useMutation({
    mutationFn: (channel: ChatChannel) =>
      api<{ code: string; expiresAt: string }>(
        'POST',
        '/corp/channels/link-code',
        { channel }
      ),
    onSuccess: (r, channel) => {
      setIssued({ channel, code: r.code, expiresAt: r.expiresAt });
      setCopied(false);
      setExpiredCode(null);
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
    <Panel
      title="Connected messaging channels"
      icon={MessageSquare}
      tone="teal"
    >
      <p className="mb-3 text-xs text-slate-500">
        Connect WhatsApp, Slack or email to submit receipt photos and expenses
        from chat. Nothing is submitted until you confirm it.
      </p>
      {linked.error && (
        <div className="mb-3 space-y-2">
          <Notice error={linked.error} />
          <button
            type="button"
            className={btnGhost}
            disabled={linked.isFetching}
            onClick={() => void linked.refetch()}
          >
            Retry
          </button>
        </div>
      )}
      <WhatsAppCard channels={linked} />

      <Notice error={makeCode.error ?? unlink.error} />
      <div className="mb-4 space-y-2">
        {others?.map((l) => (
          <div
            key={l.id}
            className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2"
          >
            <div>
              <p className="text-sm font-medium text-slate-800">
                {channelLabel(l.channel)}
              </p>
              <p className="text-xs text-slate-500">{l.account}</p>
            </div>
            {!l.managed && (
              <button
                type="button"
                className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                aria-label={`Unlink ${channelLabel(l.channel)} ${l.account}`}
                disabled={unlink.isPending}
                onClick={() => {
                  if (
                    window.confirm(
                      `Unlink ${channelLabel(l.channel)} ${l.account}? You can link it again later.`
                    )
                  )
                    unlink.mutate(l.id);
                }}
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
        ))}
      </div>

      <Label>Link Slack or email</Label>
      <div
        className="mb-3 flex flex-wrap gap-2"
        role="radiogroup"
        aria-label="Channel"
      >
        {CHANNELS.map((c) => (
          <button
            key={c.key}
            type="button"
            role="radio"
            aria-checked={selected === c.key}
            disabled={makeCode.isPending}
            onClick={() => {
              setSelected(c.key);
              setIssued(null);
            }}
            className={`rounded-full border px-4 py-1.5 text-sm ${selected === c.key ? 'border-teal-600 bg-teal-50 font-medium text-teal-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
          >
            {c.label} ·{' '}
            {linked.isPending
              ? 'Checking…'
              : linked.data?.available?.[c.key] === false
                ? 'Not configured'
                : others?.some((account) => account.channel === c.key)
                  ? 'Connected'
                  : !linked.data?.available?.[c.key]
                    ? 'Status unavailable'
                    : 'Not connected'}
          </button>
        ))}
      </div>
      <button
        type="button"
        className={btn}
        disabled={makeCode.isPending || !linked.data?.available?.[selected]}
        onClick={() => makeCode.mutate(selected)}
      >
        {makeCode.isPending ? 'Creating…' : `Get a ${current.label} link code`}
      </button>
      {linked.data?.available?.[selected] === false && (
        <p className="mt-2 text-xs text-slate-500">
          Ask your administrator to set up this channel before connecting.
        </p>
      )}

      {linkedCode && <Notice tone="success">Account connected.</Notice>}
      {issued && !linkedCode && expiredCode === issued.code && (
        <Notice tone="warn">
          This code expired. Generate a new one to connect.
        </Notice>
      )}
      {issued &&
        issued.channel === selected &&
        !linkedCode &&
        expiredCode !== issued.code && (
          <div className="mt-4 rounded-xl border border-teal-200 bg-teal-50 p-4">
            <div className="flex items-center justify-between gap-3">
              <p className="font-mono text-2xl font-semibold tracking-widest text-teal-800">
                {issued.code}
              </p>
              <button type="button" className={btnGhost} onClick={copy}>
                {copied ? <Check size={16} /> : <Copy size={16} />}{' '}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="mt-2 text-xs text-slate-600">
              {current.how} It works once and expires at{' '}
              {fmtTime(issued.expiresAt)}.
            </p>
          </div>
        )}
    </Panel>
  );
}

interface OrganisationProfile {
  name: string;
  legalName: string | null;
  gstin: string | null;
}

function OrganisationSettings({ canEdit }: { canEdit: boolean }) {
  const query = useQuery({
    queryKey: ['organization'],
    queryFn: () => api<OrganisationProfile>('GET', '/corp/organization'),
  });
  return (
    <Panel title="Organisation profile" icon={Building2} tone="blue">
      {query.isPending ? (
        <Loading />
      ) : !query.data ? (
        <div className="space-y-3">
          <Notice error={query.error} />
          <button
            type="button"
            className={btnGhost}
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Retry
          </button>
        </div>
      ) : (
        <OrganisationForm initial={query.data} canEdit={canEdit} />
      )}
    </Panel>
  );
}

function OrganisationForm({
  initial,
  canEdit,
}: {
  initial: OrganisationProfile;
  canEdit: boolean;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(initial.name);
  const [legalName, setLegalName] = useState(initial.legalName ?? '');
  const [gstin, setGstin] = useState(initial.gstin ?? '');
  const save = useMutation({
    mutationFn: () =>
      api<OrganisationProfile>(
        'PATCH',
        '/corp/organization',
        settingsOrganisationInput(name, legalName, gstin)
      ),
    onSuccess: (updated) => {
      qc.setQueryData(['organization'], updated);
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (canEdit && !save.isPending) save.mutate();
      }}
    >
      <Notice error={save.error} />
      {save.isSuccess && <Notice tone="success">Organisation saved.</Notice>}
      {!canEdit && (
        <p className="text-sm text-slate-500">
          Only finance admins can edit these details.
        </p>
      )}
      <fieldset
        className="space-y-4"
        disabled={!canEdit || save.isPending}
        onChange={() => save.reset()}
      >
        <label className="block text-sm font-medium text-slate-700">
          Organisation name{' '}
          <span className="font-normal text-slate-500">(required)</span>
          <input
            className={`${input} mt-1.5`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="organization"
            required
            maxLength={120}
          />
        </label>
        <label className="block text-sm font-medium text-slate-700">
          Registered legal name{' '}
          <span className="font-normal text-slate-500">(optional)</span>
          <input
            className={`${input} mt-1.5`}
            value={legalName}
            onChange={(e) => setLegalName(e.target.value)}
            maxLength={160}
          />
        </label>
        <label className="block text-sm font-medium text-slate-700">
          Company GSTIN{' '}
          <span className="font-normal text-slate-500">(optional)</span>
          <input
            className={`${input} mt-1.5`}
            value={gstin}
            onChange={(e) => setGstin(e.target.value.toUpperCase())}
            maxLength={15}
            spellCheck={false}
          />
        </label>
      </fieldset>
      {canEdit && (
        <button
          type="submit"
          className={`${btn} min-h-11 w-full sm:w-auto`}
          disabled={save.isPending}
        >
          <Check size={16} /> {save.isPending ? 'Saving…' : 'Save organisation'}
        </button>
      )}
    </form>
  );
}

function ProfileSettings({
  user,
  logout,
}: {
  user: { name: string; email: string };
  logout: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api(
        'PATCH',
        '/me',
        settingsProfileInput(name, email, currentPassword, newPassword)
      ),
    onSuccess: () => {
      setCurrentPassword('');
      setNewPassword('');
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });

  return (
    <Panel title="Profile information" icon={User} tone="blue">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!save.isPending) save.mutate();
        }}
      >
        <Notice error={save.error} />
        {save.isSuccess && <Notice tone="success">Profile saved.</Notice>}
        <fieldset
          className="space-y-4"
          disabled={save.isPending}
          onChange={() => save.reset()}
        >
          <label className="block text-sm font-medium text-slate-700">
            Full name
            <input
              className={`${input} mt-1.5`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              required
              maxLength={80}
            />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Work email
            <input
              className={`${input} mt-1.5`}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
            />
          </label>
          <div className="space-y-3 border-t border-slate-100 pt-4">
            <p className="text-sm font-semibold text-slate-900">
              Change password
            </p>
            <p className="text-xs text-slate-500">
              Leave both fields blank to keep your current password.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="settings-current-password"
                  className="mb-1.5 block text-sm text-slate-700"
                >
                  Current password
                </label>
                <PasswordField
                  id="settings-current-password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={setCurrentPassword}
                />
              </div>
              <div>
                <label
                  htmlFor="settings-new-password"
                  className="mb-1.5 block text-sm text-slate-700"
                >
                  New password
                </label>
                <PasswordField
                  id="settings-new-password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={setNewPassword}
                />
              </div>
            </div>
          </div>
        </fieldset>
        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            className={`${btn} min-h-11 flex-1 sm:flex-none`}
            disabled={save.isPending}
          >
            <Check size={16} /> {save.isPending ? 'Saving…' : 'Save changes'}
          </button>
          <button
            type="button"
            className={`${btnGhost} min-h-11 flex-1 sm:flex-none`}
            disabled={save.isPending}
            onClick={logout}
          >
            <LogOut size={16} /> Log out
          </button>
        </div>
      </form>
    </Panel>
  );
}

export default function Settings() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const org = me.data?.organization;
  const isAdmin = org?.role === 'FINANCE_ADMIN';
  const logout = () => {
    setToken(null);
    qc.clear();
    navigate('/login', { replace: true });
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 rounded-2xl bg-[#F4F7FF] p-3 sm:p-5">
      <PageHeader
        title="Settings"
        subtitle="Manage your profile, organisation and messaging channels."
      />
      {me.isPending ? (
        <Loading />
      ) : !me.data ? (
        <Panel title="Could not load settings">
          <Notice error={me.error} />
          <button
            type="button"
            className={btnGhost}
            disabled={me.isFetching}
            onClick={() => void me.refetch()}
          >
            Retry
          </button>
        </Panel>
      ) : (
        <>
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <ProfileSettings
              key={me.data.user.id}
              user={me.data.user}
              logout={logout}
            />
            {org && <OrganisationSettings key={org.id} canEdit={isAdmin} />}
          </div>
          {org && <ChannelsPanel />}
          {isAdmin && <RetentionPanel />}
          <InstallPanel />
        </>
      )}
    </div>
  );
}
