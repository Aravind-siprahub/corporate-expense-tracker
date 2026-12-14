import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CheckCheck, FileText, FlaskConical, Image as ImageIcon, Paperclip, RotateCcw, Send } from 'lucide-react';
import { api } from '../../_lib/api';
import { Loading, Notice, PageHeader, btnGhost, input } from '../../_components/Shell';

interface Choice {
  id: string;
  title: string;
  description?: string;
}
interface ChatMessage {
  id: string;
  direction: 'IN' | 'OUT';
  kind: 'text' | 'buttons' | 'list' | 'file';
  createdAt: string;
  text?: string | null;
  filename?: string | null;
  buttons?: Choice[];
  buttonLabel?: string;
  rows?: Choice[];
}
interface ChatState {
  label: string;
  messages: ChatMessage[];
}
interface Status {
  enabled: boolean;
  label: string;
}
/** What the person just sent, shown straight away while the system reads it. */
interface Pending {
  text?: string;
  filename?: string;
  preview?: string;
  isPdf?: boolean;
  receipt: boolean;
}

const readBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(new Error('Could not read that file'));
    r.readAsDataURL(file);
  });

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const isPdfName = (name?: string | null) => /\.pdf$/i.test(name ?? '');

/**
 * A WhatsApp-style TEST chat for development and authorised demos. It runs the same expense pipeline as WhatsApp, but
 * the answers appear here instead of being sent through Meta. Every message is a simulated test message.
 */
export default function TestChatPage() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['sim-status'], queryFn: () => api<Status>('GET', '/corp/simulator/status'), retry: false });
  const enabled = status.data?.enabled === true;
  const chat = useQuery({
    queryKey: ['sim-chat'],
    queryFn: () => api<ChatState>('GET', '/corp/simulator/messages'),
    enabled,
    // Notices from other people (a manager's decision) arrive in the background.
    refetchInterval: 3000,
  });
  const [text, setText] = useState('');
  const [picking, setPicking] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  // Previews of the receipts sent in this browser session, by order of sending (the server keeps no picture here).
  const previews = useRef<{ url: string; pdf: boolean }[]>([]);
  const galleryRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const send = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<ChatState>('POST', '/corp/simulator/send', body),
    onSuccess: (data) => {
      qc.setQueryData(['sim-chat'], data);
      // The same expense shows everywhere else in the app.
      qc.invalidateQueries({ queryKey: ['expenses'] });
      qc.invalidateQueries({ queryKey: ['approvals'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onSettled: () => setPending(null),
  });
  const reset = useMutation({
    mutationFn: () => api<ChatState>('POST', '/corp/simulator/reset'),
    onSuccess: (data) => {
      previews.current = [];
      qc.setQueryData(['sim-chat'], data);
    },
  });

  const count = (chat.data?.messages.length ?? 0) + (pending ? 1 : 0);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [count, picking]);

  if (status.isLoading) return <Loading />;
  if (!enabled) {
    return (
      <div className="mx-auto max-w-lg pt-10">
        <PageHeader title="Test chat" subtitle="Not available here" />
        <Notice tone="warn">The test chat only exists in development and authorised demo environments.</Notice>
      </div>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || send.isPending) return;
    setText('');
    setPending({ text: t, receipt: false });
    send.mutate({ text: t });
  };
  const attach = async (file: File | undefined, el: HTMLInputElement | null) => {
    if (!file || send.isPending) return;
    const pdf = file.type === 'application/pdf' || isPdfName(file.name);
    const url = pdf ? '' : URL.createObjectURL(file);
    previews.current.push({ url, pdf });
    setPending({ filename: file.name, preview: url, isPdf: pdf, receipt: true });
    if (el) el.value = '';
    try {
      send.mutate({ fileBase64: await readBase64(file), filename: file.name, mimeType: file.type || (pdf ? 'application/pdf' : undefined) });
    } catch {
      setPending(null);
    }
  };
  const tap = (c: Choice) => {
    setPicking(null);
    setPending({ text: c.title, receipt: false });
    send.mutate({ reply: { id: c.id, title: c.title } });
  };

  const label = chat.data?.label ?? status.data?.label ?? '';
  const messages = chat.data?.messages ?? [];
  // The nth file the person sent gets the nth preview, so a picture stays visible after the answer arrives.
  // Matched from the end: files sent before this session (after a reload) have no preview and must not take a newer one.
  const sentFiles = messages.filter((m) => m.kind === 'file' && m.direction === 'IN');
  const previewFor = (m: ChatMessage) => {
    const i = sentFiles.indexOf(m);
    return i < 0 ? undefined : previews.current[i - (sentFiles.length - previews.current.length)];
  };

  return (
    <div className="mx-auto flex h-[calc(100dvh-9rem)] max-w-2xl flex-col md:h-[calc(100dvh-3rem)]">
      <PageHeader
        title="Test chat"
        subtitle="A WhatsApp-style chat that uses the same expense processing as WhatsApp"
        action={
          <button className={btnGhost} onClick={() => reset.mutate()} disabled={reset.isPending}>
            <RotateCcw size={16} /> Start over
          </button>
        }
      />
      <div role="note" className="mb-2 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
        <FlaskConical size={16} className="mt-0.5 shrink-0" />
        <span>
          <strong>Simulation – Test environment.</strong> {label}. Nothing here is delivered by WhatsApp.<span className="hidden sm:inline"> Open this page as the employee and, in another window, as the manager to see approval notices.</span>
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-slate-200 shadow-sm">
        <div className="flex items-center gap-3 bg-primary-700 px-4 py-2.5 text-white">
          <img src="/logo-mark.png" alt="" width={36} height={36} className="h-9 w-9 shrink-0 rounded-full bg-white p-1" />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">Expense Tracker</div>
            <div className="truncate text-xs text-white/80">Simulated chat · test messages only</div>
          </div>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-[#efeae2] p-3" aria-live="polite" data-testid="chat-log">
          {chat.isLoading && <Loading />}
          {!chat.isLoading && messages.length === 0 && !pending && (
            <p className="pt-10 text-center text-sm text-slate-500">Attach a receipt photo or PDF, or describe an expense, to start. No command is needed.</p>
          )}
          {messages.map((m) => (
            <Bubble key={m.id} m={m} preview={previewFor(m)} busy={send.isPending} onTap={tap} onOpenList={() => setPicking(m.id)} picking={picking === m.id} onClose={() => setPicking(null)} />
          ))}
          {pending && (
            <>
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl bg-[#d9fdd3] px-3 py-2 text-sm shadow-sm">
                  {pending.preview && <img src={pending.preview} alt="Receipt being sent" className="mb-1 max-h-56 rounded-lg" />}
                  {pending.receipt && (pending.isPdf || !pending.preview) && (
                    <p className="flex items-center gap-1.5 font-medium">
                      <FileText size={16} /> {pending.filename}
                    </p>
                  )}
                  {pending.text && <p className="whitespace-pre-wrap break-words">{pending.text}</p>}
                  <div className="mt-1 text-right text-[10px] text-slate-400">Sending…</div>
                </div>
              </div>
              <div className="flex justify-start" role="status" aria-label="Processing">
                <div className="rounded-2xl bg-white px-3 py-2 text-xs text-slate-500 shadow-sm">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="flex gap-1" aria-hidden>
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-slate-400" />
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-slate-400 [animation-delay:150ms]" />
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-slate-400 [animation-delay:300ms]" />
                    </span>
                    {pending.receipt ? 'Reading your receipt…' : 'Working on it…'}
                  </span>
                </div>
              </div>
            </>
          )}
          <div ref={endRef} />
        </div>

        <form onSubmit={submit} className="flex items-center gap-2 border-t border-slate-200 bg-slate-50 p-2">
          <input ref={galleryRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="hidden" aria-label="Choose a photo or PDF" onChange={(e) => attach(e.target.files?.[0], e.target)} />
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" aria-label="Take a photo of a receipt" onChange={(e) => attach(e.target.files?.[0], e.target)} />
          <button type="button" aria-label="Attach a photo or PDF" title="Photo or PDF" className="rounded-full p-2 text-slate-500 hover:bg-slate-200 disabled:opacity-50" onClick={() => galleryRef.current?.click()} disabled={send.isPending}>
            <Paperclip size={20} />
          </button>
          <button type="button" aria-label="Take a photo" title="Camera (on phones)" className="rounded-full p-2 text-slate-500 hover:bg-slate-200 disabled:opacity-50" onClick={() => cameraRef.current?.click()} disabled={send.isPending}>
            <Camera size={20} />
          </button>
          <input className={`${input} !rounded-full`} value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a message, or attach a receipt" maxLength={4000} aria-label="Message" />
          <button className="rounded-full bg-primary-600 p-2.5 text-white hover:bg-primary-700 disabled:opacity-50" type="submit" disabled={send.isPending || !text.trim()} aria-label="Send">
            <Send size={18} />
          </button>
        </form>
      </div>
      {(send.error || chat.error) && (
        <div className="mt-2">
          <Notice error={send.error ?? chat.error} />
        </div>
      )}
      <p className="mt-2 text-center text-xs text-slate-500">
        Expenses made here appear on the <Link className="underline" to="/expenses">Expenses</Link> page like any other.
      </p>
    </div>
  );
}

function Bubble({
  m,
  preview,
  busy,
  onTap,
  onOpenList,
  picking,
  onClose,
}: {
  m: ChatMessage;
  preview?: { url: string; pdf: boolean };
  busy: boolean;
  onTap: (c: Choice) => void;
  onOpenList: () => void;
  picking: boolean;
  onClose: () => void;
}) {
  const mine = m.direction === 'IN';
  return (
    <div className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm shadow-sm ${mine ? 'bg-[#d9fdd3]' : 'bg-white'}`}>
        <span className="mb-1 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800">Test message</span>
        {m.kind === 'file' && preview?.url && !preview.pdf && (
          <img src={preview.url} alt={m.filename ?? 'Receipt'} className="mb-1 block max-h-56 rounded-lg" />
        )}
        {m.kind === 'file' && (!preview?.url || preview.pdf) && (
          <p className="flex items-center gap-1.5 font-medium">
            {isPdfName(m.filename) ? <FileText size={16} /> : <ImageIcon size={16} />} {m.filename ?? 'Receipt'}
          </p>
        )}
        {m.text && <p className="whitespace-pre-wrap break-words">{m.text}</p>}
        {m.kind === 'buttons' && (
          <div className="mt-2 flex flex-col gap-1.5">
            {m.buttons?.map((b) => (
              <button key={b.id} disabled={busy} onClick={() => onTap(b)} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-center text-sm font-semibold text-primary-700 hover:bg-slate-100 disabled:opacity-50">
                {b.title}
              </button>
            ))}
          </div>
        )}
        {m.kind === 'list' && (
          <div className="mt-2">
            <button disabled={busy} onClick={onOpenList} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-center text-sm font-semibold text-primary-700 hover:bg-slate-100 disabled:opacity-50">
              {m.buttonLabel ?? 'Choose'}
            </button>
            {picking && (
              <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
                {m.rows?.map((r) => (
                  <li key={r.id}>
                    <button disabled={busy} onClick={() => onTap(r)} className="block w-full px-3 py-2 text-left hover:bg-slate-50 disabled:opacity-50">
                      <span className="block text-sm font-medium">{r.title}</span>
                      {r.description && <span className="block text-xs text-slate-500">{r.description}</span>}
                    </button>
                  </li>
                ))}
                <li>
                  <button onClick={onClose} className="block w-full px-3 py-2 text-left text-xs text-slate-500 hover:bg-slate-50">
                    Close
                  </button>
                </li>
              </ul>
            )}
          </div>
        )}
        <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-400">
          {time(m.createdAt)}
          {mine && <CheckCheck size={12} aria-hidden />}
        </div>
      </div>
    </div>
  );
}
