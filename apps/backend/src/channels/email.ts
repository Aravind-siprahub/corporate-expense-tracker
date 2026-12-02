// Email channel (inbound): an employee mails a receipt to the expenses mailbox and gets the reply by email.
//
// How it works: the server reads UNREAD mail from one mailbox through Microsoft Graph on a timer (polling needs no public
// address), turns each message into the common NormalizedMessage and hands it to the same pipeline as every other channel.
// Replies go out through the existing no-reply sender (src/mail.ts).
//
// Safety rules (see docs/channel-integration-requirements.md, section 4):
//  - Email sender addresses can be forged. Mail whose sender authentication (SPF, DKIM, DMARC) did not pass is refused,
//    unless EMAIL_REQUIRE_SENDER_AUTH=false (then it is only logged).
//  - Automatic mail (out-of-office, bounces, mailing lists, our own mail) is ignored, so two robots can never loop.
//  - Only the first usable attachment is taken (JPEG, PNG, WebP or PDF, 10 MB at most); inline signature images are ignored.
//  - A message is marked read after it is handled, and its id is stored once, so a repeat poll never duplicates it.
//
// Environment (without EMAIL_INBOX the poller does not start and nothing else changes):
//   EMAIL_INBOX                  the mailbox that receives expenses, e.g. expenses@yourcompany.com
//   ENTRA_TENANT_ID, ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET   the same app registration used for sending; it also needs the
//                                Microsoft Graph application permissions Mail.Read and Mail.ReadWrite (restricted to this mailbox)
//   MAIL_SENDER                  the no-reply mailbox replies are sent from (already used for invites)
//   EMAIL_POLL_SECONDS           optional, default 60 (minimum 15)
//   EMAIL_REQUIRE_SENDER_AUTH    optional, default true
import { normalizeCode } from '../codes';
import { sendMail } from '../mail';
import { registerAdapter, type ChannelAdapter, type NormalizedMessage } from './types';

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_TEXT = 4000;
const GRAPH = 'https://graph.microsoft.com/v1.0';
const EMAIL_SHAPE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

type Env = NodeJS.ProcessEnv;
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface EmailConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  inbox: string;
  requireSenderAuth: boolean;
  pollSeconds: number;
}

/** The inbound mail settings, or null when they are not all present (the feature is then simply off). */
export function readEmailConfig(env: Env = process.env): EmailConfig | null {
  const get = (k: string) => env[k]?.trim() ?? '';
  const inbox = get('EMAIL_INBOX').toLowerCase();
  const tenantId = get('ENTRA_TENANT_ID');
  const clientId = get('ENTRA_CLIENT_ID');
  const clientSecret = get('ENTRA_CLIENT_SECRET');
  if (!EMAIL_SHAPE.test(inbox) || !tenantId || !clientId || !clientSecret) return null;
  const seconds = Number(get('EMAIL_POLL_SECONDS'));
  return {
    tenantId,
    clientId,
    clientSecret,
    inbox,
    requireSenderAuth: get('EMAIL_REQUIRE_SENDER_AUTH').toLowerCase() !== 'false',
    pollSeconds: Number.isFinite(seconds) && seconds >= 15 ? Math.floor(seconds) : 60,
  };
}

export const emailConfigured = (env: Env = process.env) => readEmailConfig(env) !== null;

// ───────────────────────── reading one message ─────────────────────────

/** The parts of a Microsoft Graph message this channel uses. */
export interface GraphMessage {
  id: string;
  internetMessageId?: string | null;
  subject?: string | null;
  bodyPreview?: string | null;
  hasAttachments?: boolean;
  from?: { emailAddress?: { address?: string | null } | null } | null;
  internetMessageHeaders?: { name: string; value: string }[] | null;
  attachments?: GraphAttachment[] | null;
}

export interface GraphAttachment {
  id: string;
  name?: string | null;
  contentType?: string | null;
  size?: number | null;
  isInline?: boolean | null;
  '@odata.type'?: string;
}

export type SkipReason = 'no-sender' | 'own-mail' | 'automatic' | 'sender-not-verified';
export type EmailOutcome = { kind: 'message'; message: NormalizedMessage } | { kind: 'skip'; reason: SkipReason };

const header = (m: GraphMessage, name: string) =>
  m.internetMessageHeaders?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value?.trim() ?? '';

const AUTO_SUBJECT = /^\s*(automatic reply|auto[- ]?reply|out of office|undeliverable|delivery (status )?notification|mail delivery failed|returned mail)/i;
const AUTO_LOCAL_PART = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounce[s]?)([+._-].*)?$/i;

/** True for mail written by a machine: auto-replies, bounces, newsletters and mailing lists. Replying to these could start a loop. */
export function isAutomaticMail(m: GraphMessage, sender: string): boolean {
  const autoSubmitted = header(m, 'Auto-Submitted').toLowerCase();
  if (autoSubmitted && autoSubmitted !== 'no') return true;
  if (/^(bulk|list|junk|auto_reply)$/i.test(header(m, 'Precedence'))) return true;
  if (header(m, 'X-Auto-Response-Suppress') || header(m, 'List-Id') || header(m, 'List-Unsubscribe')) return true;
  if (AUTO_SUBJECT.test(m.subject ?? '')) return true;
  return AUTO_LOCAL_PART.test(sender.split('@')[0] ?? '');
}

/**
 * Did the receiving server verify who sent this? Reads the Authentication-Results header the mail server added.
 * Any "fail" refuses; otherwise at least one of DMARC, DKIM or SPF must say "pass". A missing header is not verified.
 */
export function senderVerified(m: GraphMessage): boolean {
  const h = header(m, 'Authentication-Results').toLowerCase();
  if (!h) return false;
  if (/\b(dmarc|dkim|spf)=(fail|softfail|permerror)\b/.test(h)) return false;
  return /\b(dmarc|dkim|spf)=pass\b/.test(h);
}

/**
 * Picks the text the pipeline should read. A link code (8 letters and digits) in the subject or on the first line of the
 * body wins, so "ABCD-2345" works as a subject or as a one-line mail. Otherwise the body, or the subject when there is no body.
 */
export function pickText(subject: string | null | undefined, bodyPreview: string | null | undefined): string | null {
  const body = (bodyPreview ?? '').replace(/\r/g, '').trim();
  const firstLine = body.split('\n').find((l) => l.trim())?.trim() ?? '';
  for (const candidate of [subject ?? '', firstLine]) {
    if (/^[A-Z2-9]{8}$/.test(normalizeCode(candidate)) && candidate.replace(/[A-Za-z0-9\s-]/g, '') === '') return candidate.trim();
  }
  const text = body || (subject ?? '').trim();
  return text ? text.slice(0, MAX_TEXT) : null;
}

/** The first real receipt file: not inline, not a mail-in-mail or calendar item, a supported type and not too large. */
export function pickAttachment(list: GraphAttachment[] | null | undefined): GraphAttachment | null {
  for (const a of list ?? []) {
    if (a['@odata.type'] && a['@odata.type'] !== '#microsoft.graph.fileAttachment') continue;
    if (a.isInline) continue;
    const mime = (a.contentType ?? '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_MIME.has(mime)) continue;
    if (typeof a.size === 'number' && a.size > MAX_BYTES) continue;
    return a;
  }
  return null;
}

/** One Graph message to what the pipeline needs, or the reason it must be ignored. Pure: no network. */
export function normalizeEmail(m: GraphMessage, cfg: Pick<EmailConfig, 'inbox' | 'requireSenderAuth'>, ownAddresses: string[] = []): EmailOutcome {
  const sender = (m.from?.emailAddress?.address ?? '').trim().toLowerCase();
  if (!EMAIL_SHAPE.test(sender)) return { kind: 'skip', reason: 'no-sender' };
  if (sender === cfg.inbox || ownAddresses.map((a) => a.toLowerCase()).includes(sender)) return { kind: 'skip', reason: 'own-mail' };
  if (isAutomaticMail(m, sender)) return { kind: 'skip', reason: 'automatic' };
  if (cfg.requireSenderAuth && !senderVerified(m)) return { kind: 'skip', reason: 'sender-not-verified' };

  const file = pickAttachment(m.attachments);
  const message: NormalizedMessage = {
    channel: 'EMAIL',
    externalId: sender,
    providerMessageId: m.internetMessageId?.trim() || m.id,
    text: pickText(m.subject, m.bodyPreview),
    ...(file
      ? { attachment: { mimeType: file.contentType?.split(';')[0].trim().toLowerCase() ?? null, filename: file.name ?? null, ref: { messageId: m.id, attachmentId: file.id } } }
      : {}),
  };
  return { kind: 'message', message };
}

// ───────────────────────── talking to Microsoft Graph ─────────────────────────

function describeError(body: unknown): string {
  const e = (body as { error?: { code?: unknown } | string } | null)?.error;
  if (typeof e === 'string') return e;
  return e && typeof e === 'object' ? String(e.code ?? 'error') : 'no details';
}

/** A small client for the inbox. The token is cached until shortly before it expires. */
export function createGraphInbox(cfg: EmailConfig, fetchImpl: FetchLike = (u, i) => fetch(u, i), now: () => number = Date.now) {
  let token: { value: string; expiresAt: number } | null = null;

  async function getToken(force = false): Promise<string> {
    if (!force && token && token.expiresAt > now()) return token.value;
    const res = await fetchImpl(`https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
    if (!res.ok || !body?.access_token) throw new Error(`Microsoft sign-in failed (${res.status}: ${describeError(body)})`);
    token = { value: body.access_token, expiresAt: now() + Math.max(60, body.expires_in ?? 3600) * 1000 - 60_000 };
    return token.value;
  }

  async function graph(path: string, init: RequestInit = {}): Promise<Response> {
    const call = async (force: boolean) =>
      fetchImpl(`${GRAPH}/users/${encodeURIComponent(cfg.inbox)}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${await getToken(force)}`, 'content-type': 'application/json', ...(init.headers as Record<string, string> | undefined) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    const res = await call(false);
    return res.status === 401 ? call(true) : res;
  }

  return {
    /** Unread messages, oldest first, each with the headers and the list of attachments (names and types only). */
    async listUnread(limit = 20): Promise<GraphMessage[]> {
      const q = new URLSearchParams({
        $filter: 'isRead eq false',
        $orderby: 'receivedDateTime asc',
        $top: String(limit),
        $select: 'id,internetMessageId,subject,bodyPreview,hasAttachments,from,internetMessageHeaders',
      });
      const res = await graph(`/mailFolders/inbox/messages?${q}`);
      const body = (await res.json().catch(() => null)) as { value?: GraphMessage[] } | null;
      if (!res.ok || !Array.isArray(body?.value)) throw new Error(`could not read the inbox (${res.status}: ${describeError(body)})`);
      const out: GraphMessage[] = [];
      for (const m of body.value) {
        if (m.hasAttachments) {
          const r = await graph(`/messages/${encodeURIComponent(m.id)}/attachments?$select=id,name,contentType,size,isInline`);
          const a = (await r.json().catch(() => null)) as { value?: GraphAttachment[] } | null;
          m.attachments = r.ok && Array.isArray(a?.value) ? a.value : [];
        }
        out.push(m);
      }
      return out;
    },
    async markRead(id: string): Promise<void> {
      const res = await graph(`/messages/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ isRead: true }) });
      if (!res.ok) throw new Error(`could not mark a message as read (${res.status})`);
    },
    async attachmentBytes(messageId: string, attachmentId: string): Promise<Buffer> {
      const res = await graph(`/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`);
      const body = (await res.json().catch(() => null)) as { contentBytes?: string; contentType?: string; size?: number } | null;
      if (!res.ok || !body?.contentBytes) throw new Error(`attachment download failed (${res.status})`);
      const mime = (body.contentType ?? '').split(';')[0].trim().toLowerCase();
      if (!ALLOWED_MIME.has(mime)) throw new Error('Unsupported email attachment type');
      const buf = Buffer.from(body.contentBytes, 'base64');
      if (buf.length > MAX_BYTES) throw new Error('The email attachment is too large');
      return buf;
    },
  };
}

// ───────────────────────── the channel adapter and the poller ─────────────────────────

export function createEmailAdapter(
  getConfig: () => EmailConfig | null = () => readEmailConfig(),
  send: (to: string, subject: string, text: string) => Promise<boolean> = (to, s, t) => sendMail(to, s, t),
  fetchImpl: FetchLike = (u, i) => fetch(u, i),
): ChannelAdapter {
  return {
    channel: 'EMAIL',
    async fetchAttachment(ref) {
      const cfg = getConfig();
      if (!cfg) throw new Error('Email is not configured');
      const { messageId, attachmentId } = ref as { messageId?: unknown; attachmentId?: unknown };
      if (typeof messageId !== 'string' || typeof attachmentId !== 'string' || !messageId || !attachmentId) throw new Error('The email attachment has no valid reference');
      return createGraphInbox(cfg, fetchImpl).attachmentBytes(messageId, attachmentId);
    },
    async send(externalId, text) {
      // sendMail never throws; it resolves false when Microsoft did not accept the message.
      const ok = await send(externalId, 'Expense Tracker', text.slice(0, MAX_TEXT));
      if (!ok) throw new Error('The email reply was not accepted by the mail server');
    },
  };
}

export const emailAdapter = createEmailAdapter();
registerAdapter(emailAdapter);

export interface PollResult {
  seen: number;
  accepted: number;
  skipped: Record<string, number>;
}

/**
 * One pass over the inbox. `ingest` is the pipeline entry point (passed in so this file does not depend on it).
 * A message is marked read only after it was handled; if handling fails it stays unread and is tried again on the next pass.
 */
export async function pollInbox(
  cfg: EmailConfig,
  ingest: (m: NormalizedMessage) => Promise<unknown>,
  fetchImpl: FetchLike = (u, i) => fetch(u, i),
  ownAddresses: string[] = [process.env.MAIL_SENDER?.trim() ?? ''].filter(Boolean),
): Promise<PollResult> {
  const inbox = createGraphInbox(cfg, fetchImpl);
  const result: PollResult = { seen: 0, accepted: 0, skipped: {} };
  for (const m of await inbox.listUnread()) {
    result.seen += 1;
    const outcome = normalizeEmail(m, cfg, ownAddresses);
    if (outcome.kind === 'skip') {
      result.skipped[outcome.reason] = (result.skipped[outcome.reason] ?? 0) + 1;
      console.warn(`[email] ignored a message (${outcome.reason})`); // never the sender or the text
      await inbox.markRead(m.id).catch(() => undefined);
      continue;
    }
    try {
      await ingest(outcome.message);
    } catch (e) {
      console.error('[email] could not accept a message, will retry:', e instanceof Error ? e.message : e);
      continue;
    }
    result.accepted += 1;
    await inbox.markRead(m.id).catch((e) => console.warn('[email]', e instanceof Error ? e.message : e));
  }
  return result;
}

/** Starts the polling loop when the inbox is configured. Returns a function that stops it, or null when email is off. */
export function startEmailPoller(ingest: (m: NormalizedMessage) => Promise<unknown>): (() => void) | null {
  const cfg = readEmailConfig();
  if (!cfg) {
    console.log('[email] inbound is off (set EMAIL_INBOX and the ENTRA_* values to turn it on)');
    return null;
  }
  console.log(`[email] reading ${cfg.inbox} every ${cfg.pollSeconds}s${cfg.requireSenderAuth ? '' : ' (sender authentication NOT required)'}`);
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await pollInbox(cfg, ingest);
    } catch (e) {
      console.warn('[email] poll failed:', e instanceof Error ? e.message : e);
    } finally {
      busy = false;
    }
  }, cfg.pollSeconds * 1000);
  return () => clearInterval(timer);
}
