// Slack channel: verifies Slack's signed events, reduces a direct message to the common NormalizedMessage, downloads
// shared files with the bot token and posts replies in the same direct message.
//
// Environment (real values only; with these empty the webhook answers 503 and nothing else changes):
//   SLACK_BOT_TOKEN       xoxb-... token of the installed app
//   SLACK_SIGNING_SECRET  from the Slack app's Basic Information page; checks every incoming event
import { createHmac, timingSafeEqual } from 'crypto';
import { registerAdapter, type ChannelAdapter, type NormalizedMessage } from './types';

/** Slack signs timestamp + body. A request older than this is refused, so a captured request cannot be replayed later. */
export const SLACK_REPLAY_WINDOW_SECONDS = 5 * 60;
const FILE_HOSTS = new Set(['files.slack.com']);
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

export function slackConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.SLACK_SIGNING_SECRET?.trim());
}

/** True only when the signature matches the exact raw body and the timestamp is recent. */
export function verifySlackSignature(
  secret: string,
  timestamp: string | undefined,
  signature: string | undefined,
  rawBody: Buffer | string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isInteger(ts) || Math.abs(nowSeconds - ts) > SLACK_REPLAY_WINDOW_SECONDS) return false;
  const expected = `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:`).update(rawBody).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface SlackFile {
  url_private_download?: string;
  url_private?: string;
  mimetype?: string;
  name?: string;
}

/**
 * An event_callback payload to a message, or null when it must be ignored: not a message, not a direct message to the
 * bot (channels and groups are ignored), sent by a bot (including our own replies, which would loop), an edit or delete.
 */
export function normalizeSlackEvent(payload: any): NormalizedMessage | null {
  if (payload?.type !== 'event_callback') return null;
  const e = payload.event;
  if (!e || e.type !== 'message' || e.channel_type !== 'im') return null;
  if (e.bot_id || e.subtype === 'bot_message') return null;
  if (e.subtype && e.subtype !== 'file_share') return null;
  if (typeof e.user !== 'string' || !e.user) return null;
  const file: SlackFile | undefined = Array.isArray(e.files) ? e.files.find((f: SlackFile) => f.mimetype && ALLOWED_MIME.has(f.mimetype)) : undefined;
  const url = file?.url_private_download ?? file?.url_private;
  const text = typeof e.text === 'string' && e.text.trim() ? e.text : null;
  if (!text && !url) return null;
  return {
    channel: 'SLACK',
    externalId: e.user,
    // The event id is what Slack repeats on a retry, so it is what makes a retry harmless.
    providerMessageId: String(payload.event_id ?? `${e.channel}:${e.ts}`),
    text,
    attachment: url ? { mimeType: file!.mimetype ?? null, filename: file!.name ?? null, ref: { url } } : null,
  };
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createSlackAdapter(getToken: () => string | undefined = () => process.env.SLACK_BOT_TOKEN?.trim(), fetchImpl: FetchLike = (u, i) => fetch(u, i)): ChannelAdapter {
  const token = () => {
    const t = getToken();
    if (!t) throw new Error('SLACK_BOT_TOKEN is not set');
    return t;
  };
  return {
    channel: 'SLACK',
    async fetchAttachment(ref) {
      const raw = ref.url;
      if (typeof raw !== 'string') throw new Error('The Slack attachment has no url');
      const url = new URL(raw);
      // The bot token must never be sent anywhere except Slack's file host.
      if (url.protocol !== 'https:' || !FILE_HOSTS.has(url.hostname)) throw new Error('Refusing to download from a non-Slack address');
      const res = await fetchImpl(url.toString(), { headers: { authorization: `Bearer ${token()}` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`Slack file download failed (${res.status})`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BYTES) throw new Error('The Slack file is too large');
      return buf;
    },
    async send(externalId, text) {
      // Posting to a user id delivers into the direct message with the bot.
      const res = await fetchImpl('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ channel: externalId, text }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      // Slack answers 200 with ok:false for most failures, so the body is what counts.
      if (!res.ok || !body?.ok) throw new Error(`Slack refused the message: ${body?.error ?? res.status}`);
    },
  };
}

export const slackAdapter = createSlackAdapter();
registerAdapter(slackAdapter);
