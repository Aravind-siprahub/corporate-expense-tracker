// WhatsApp channel (Meta Cloud API): verifies Meta's signed webhooks, reduces a message to the common NormalizedMessage,
// downloads receipt media with the access token and sends replies through the Graph API.
//
// Environment (real values only; with WHATSAPP_APP_SECRET empty the webhook answers 503 and nothing else changes):
//   WHATSAPP_ACCESS_TOKEN     token used to send replies and download media
//   WHATSAPP_PHONE_NUMBER_ID  id of the business number (about 15 digits, not the phone number)
//   WHATSAPP_APP_SECRET       Meta app secret; checks X-Hub-Signature-256 on every webhook
//   WHATSAPP_VERIFY_TOKEN     the value typed into Meta's "Verify and save" form (answers the GET challenge)
//   WHATSAPP_GRAPH_VERSION    e.g. v25.0 (optional, defaults below)
import { createHmac, timingSafeEqual } from 'crypto';
import { registerAdapter, type ChannelAdapter, type NormalizedMessage, type OutgoingMessage } from './types';
import { assertSendingAllowed } from './sendBreaker';

const DEFAULT_GRAPH_VERSION = 'v25.0';
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REPLY = 4000; // WhatsApp's own limit is 4096
const GRAPH_HOST = 'graph.facebook.com';
/** The ids we put on buttons and list rows look like "cf:<expense id>". Anything else coming back is not ours. */
export const REPLY_ID_PATTERN = /^[a-z]{2}:[A-Za-z0-9:_-]{1,200}$/;
// WhatsApp's own limits for interactive messages.
const MAX_BODY = 1024;
const MAX_BUTTON_TITLE = 20;
const MAX_ROW_TITLE = 24;
const MAX_ROW_DESCRIPTION = 72;
const MAX_BUTTONS = 3;
const MAX_ROWS = 10;
/** Media is served from Meta's CDN. The access token is only ever sent to hosts that end in one of these. */
const MEDIA_HOST_SUFFIXES = ['.fbcdn.net', '.whatsapp.net', '.facebook.com', '.whatsapp.com'];
/**
 * Meta's current media host (a real photo's download address is https://lookaside.fbsbx.com/whatsapp_business/attachments/...).
 * Only this exact host: other fbsbx.com names can hold content that outsiders upload, and the token must never go there.
 */
const MEDIA_HOSTS_EXACT = ['lookaside.fbsbx.com'];
export const isMetaMediaHost = (hostname: string) => MEDIA_HOSTS_EXACT.includes(hostname) || MEDIA_HOST_SUFFIXES.some((x) => hostname.endsWith(x));

export function whatsappConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.WHATSAPP_APP_SECRET?.trim());
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** True only when `X-Hub-Signature-256` is the HMAC-SHA256 of the exact raw body under the app secret. */
export function verifyWhatsAppSignature(secret: string, signature: string | undefined, rawBody: Buffer | string): boolean {
  if (!secret || !signature) return false;
  const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  return safeEqual(expected, signature);
}

/** The GET Meta makes when the callback URL is saved. Returns the challenge to echo, or null to refuse. */
export function whatsappVerifyChallenge(query: Record<string, unknown>, verifyToken: string | undefined): string | null {
  if (!verifyToken) return null;
  const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = query;
  if (mode !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string' || !challenge) return null;
  return safeEqual(token, verifyToken) ? challenge : null;
}

const SENT_AT_MAX_AGE_MS = 8 * 24 * 60 * 60 * 1000; // Meta retries a webhook for up to 7 days
const SENT_AT_FUTURE_SLACK_MS = 5 * 60 * 1000;

/**
 * When the person actually sent the message: Meta's `timestamp` (unix seconds, as text). WhatsApp's 24-hour window runs
 * from THIS moment, not from when our server got round to processing the webhook, so a late or retried delivery must not
 * stretch the window. A missing, malformed, far-future or implausibly old value is ignored (null), and the time we
 * received it is used instead.
 */
export function sentAtOf(timestamp: unknown, now: number = Date.now()): Date | null {
  const s = typeof timestamp === 'string' || typeof timestamp === 'number' ? String(timestamp).trim() : '';
  if (!/^[0-9]{9,11}$/.test(s)) return null;
  const ms = Number(s) * 1000;
  if (ms > now + SENT_AT_FUTURE_SLACK_MS || ms < now - SENT_AT_MAX_AGE_MS) return null;
  return new Date(Math.min(ms, now));
}

/**
 * A webhook body to the messages in it (one delivery can carry several). Delivery receipts ("statuses"), reactions and
 * anything not sent by a person are skipped. A type we cannot use (voice note, sticker, location) still comes through
 * with no text and no file, so the person is told what is supported instead of being ignored.
 */
export function normalizeWhatsAppPayload(payload: any): NormalizedMessage[] {
  if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return [];
  const out: NormalizedMessage[] = [];
  for (const entry of payload.entry) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field !== 'messages') continue;
      const messages = change.value?.messages;
      if (!Array.isArray(messages)) continue;
      for (const m of messages) {
        if (typeof m?.id !== 'string' || typeof m.from !== 'string' || !/^\d{6,20}$/.test(m.from)) continue;
        if (m.type === 'reaction' || m.type === 'system' || m.type === 'unsupported') continue;
        const base = { channel: 'WHATSAPP' as const, externalId: `+${m.from}`, providerMessageId: m.id, sentAt: sentAtOf(m.timestamp) };
        if (m.type === 'text' && typeof m.text?.body === 'string') {
          out.push({ ...base, text: m.text.body.trim() || null });
        } else if (m.type === 'interactive') {
          // A tap on one of our buttons or list rows. Only ids that match our own pattern are accepted.
          const r = m.interactive?.button_reply ?? m.interactive?.list_reply;
          if (typeof r?.id === 'string' && REPLY_ID_PATTERN.test(r.id)) out.push({ ...base, text: null, reply: { id: r.id, title: typeof r.title === 'string' ? r.title.slice(0, 80) : null } });
          else out.push({ ...base, text: null });
        } else if ((m.type === 'image' || m.type === 'document') && typeof m[m.type]?.id === 'string') {
          const media = m[m.type];
          const mime = typeof media.mime_type === 'string' ? media.mime_type.split(';')[0].trim().toLowerCase() : null;
          if (mime && !ALLOWED_MIME.has(mime)) {
            out.push({ ...base, text: null }); // a Word file, a zip...: answered with "unsupported"
            continue;
          }
          out.push({
            ...base,
            text: typeof media.caption === 'string' && media.caption.trim() ? media.caption.trim() : null,
            attachment: { mimeType: mime, filename: typeof media.filename === 'string' ? media.filename : null, ref: { mediaId: media.id } },
          });
        } else {
          out.push({ ...base, text: null });
        }
      }
    }
  }
  return out;
}

/** A delivery report from Meta about a message WE sent: only failures matter here (sent, delivered and read are ignored). */
export interface FailedDelivery {
  /** Meta's id of the message we sent. */
  messageId: string;
  /** The person we tried to reach, as +digits. */
  recipient: string;
  code: number | null;
  title: string | null;
}

export function normalizeWhatsAppStatuses(payload: any): FailedDelivery[] {
  if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return [];
  const out: FailedDelivery[] = [];
  for (const entry of payload.entry) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field !== 'messages' || !Array.isArray(change.value?.statuses)) continue;
      for (const s of change.value.statuses) {
        if (s?.status !== 'failed' || typeof s.id !== 'string' || typeof s.recipient_id !== 'string' || !/^\d{6,20}$/.test(s.recipient_id)) continue;
        const e = Array.isArray(s.errors) ? s.errors[0] : null;
        out.push({
          messageId: s.id,
          recipient: `+${s.recipient_id}`,
          code: typeof e?.code === 'number' ? e.code : null,
          title: typeof e?.title === 'string' ? e.title.slice(0, 120) : null,
        });
      }
    }
  }
  return out;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface WhatsAppConfig {
  accessToken?: string;
  phoneNumberId?: string;
  graphVersion?: string;
}
const envConfig = (): WhatsAppConfig => ({
  accessToken: process.env.WHATSAPP_ACCESS_TOKEN?.trim(),
  phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID?.trim(),
  graphVersion: process.env.WHATSAPP_GRAPH_VERSION?.trim() || DEFAULT_GRAPH_VERSION,
});

const clip = (t: string, n: number) => (t.length <= n ? t : t.slice(0, n - 1) + '…');

/**
 * The "interactive" part of a WhatsApp message: up to 3 reply buttons, or a list of up to 10 rows. Titles and the body are
 * cut to WhatsApp's limits so a long merchant name cannot make Meta refuse the whole message.
 */
export function buildInteractive(message: Exclude<OutgoingMessage, { kind: 'text' }>): Record<string, unknown> {
  if (message.kind === 'buttons') {
    if (message.buttons.length < 1 || message.buttons.length > MAX_BUTTONS) throw new Error('A message needs 1 to 3 reply buttons');
    return {
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: clip(message.text, MAX_BODY) },
        action: { buttons: message.buttons.map((b) => ({ type: 'reply', reply: { id: b.id.slice(0, 256), title: clip(b.title, MAX_BUTTON_TITLE) } })) },
      },
    };
  }
  if (message.rows.length < 1 || message.rows.length > MAX_ROWS) throw new Error('A list needs 1 to 10 rows');
  return {
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: clip(message.text, MAX_BODY) },
      action: {
        button: clip(message.buttonLabel, MAX_BUTTON_TITLE),
        sections: [
          {
            rows: message.rows.map((r) => ({
              id: r.id.slice(0, 200),
              title: clip(r.title, MAX_ROW_TITLE),
              ...(r.description ? { description: clip(r.description, MAX_ROW_DESCRIPTION) } : {}),
            })),
          },
        ],
      },
    },
  };
}

export function createWhatsAppAdapter(getConfig: () => WhatsAppConfig = envConfig, fetchImpl: FetchLike = (u, i) => fetch(u, i), guard: () => Promise<void> = assertSendingAllowed): ChannelAdapter {
  const need = () => {
    const c = getConfig();
    if (!c.accessToken) throw new Error('WHATSAPP_ACCESS_TOKEN is not set');
    return { token: c.accessToken, phoneNumberId: c.phoneNumberId, version: c.graphVersion || DEFAULT_GRAPH_VERSION };
  };
  /** One POST to Meta. Returns Meta's id for the message. "Accepted" is all that means: delivery is reported later. */
  const post = async (externalId: string, content: Record<string, unknown>): Promise<string | undefined> => {
    const { token, phoneNumberId, version } = need();
    if (!phoneNumberId) throw new Error('WHATSAPP_PHONE_NUMBER_ID is not set');
    await guard();
    const res = await fetchImpl(`https://${GRAPH_HOST}/${version}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: externalId.replace(/\D/g, ''), ...content }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      // Meta's error code is useful (131047 = more than 24 hours since the person last wrote, 190 = expired token); the text is not logged.
      const body = (await res.json().catch(() => null)) as { error?: { code?: number } } | null;
      throw new Error(`WhatsApp refused the message (${res.status}${body?.error?.code ? `, code ${body.error.code}` : ''})`);
    }
    const ok = (await res.json().catch(() => null)) as { messages?: { id?: string }[] } | null;
    return typeof ok?.messages?.[0]?.id === 'string' ? ok.messages[0].id : undefined;
  };

  return {
    channel: 'WHATSAPP',
    interactive: true,
    async fetchAttachment(ref) {
      const mediaId = ref.mediaId;
      if (typeof mediaId !== 'string' || !/^\d{5,30}$/.test(mediaId)) throw new Error('The WhatsApp attachment has no valid media id');
      const { token, version } = need();
      const auth = { authorization: `Bearer ${token}` };
      // Step 1: the media id resolves to a short-lived download address.
      const meta = await fetchImpl(`https://${GRAPH_HOST}/${version}/${mediaId}`, { headers: auth, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!meta.ok) throw new Error(`WhatsApp media lookup failed (${meta.status})`);
      const info = (await meta.json().catch(() => null)) as { url?: string; mime_type?: string; file_size?: number } | null;
      if (!info?.url) throw new Error('WhatsApp returned no media address');
      const mime = info.mime_type?.split(';')[0].trim().toLowerCase();
      if (!mime || !ALLOWED_MIME.has(mime)) throw new Error('Unsupported WhatsApp file type');
      if (typeof info.file_size === 'number' && info.file_size > MAX_BYTES) throw new Error('The WhatsApp file is too large');
      const url = new URL(info.url);
      // The token must never be sent anywhere except Meta's own hosts.
      if (url.protocol !== 'https:' || !isMetaMediaHost(url.hostname)) throw new Error('Refusing to download from a non-Meta address');
      // Step 2: the bytes.
      const res = await fetchImpl(url.toString(), { headers: auth, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`WhatsApp file download failed (${res.status})`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BYTES) throw new Error('The WhatsApp file is too large');
      return buf;
    },
    async send(externalId, text) {
      return post(externalId, { type: 'text', text: { body: text.slice(0, MAX_REPLY), preview_url: false } });
    },
    async sendInteractive(externalId, message) {
      return post(externalId, buildInteractive(message));
    },
  };
}

export const whatsappAdapter = createWhatsAppAdapter();
registerAdapter(whatsappAdapter);
