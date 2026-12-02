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
import { registerAdapter, type ChannelAdapter, type NormalizedMessage } from './types';

const DEFAULT_GRAPH_VERSION = 'v25.0';
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REPLY = 4000; // WhatsApp's own limit is 4096
const GRAPH_HOST = 'graph.facebook.com';
/** Media is served from Meta's CDN. The access token is only ever sent to hosts that end in one of these. */
const MEDIA_HOST_SUFFIXES = ['.fbcdn.net', '.whatsapp.net', '.facebook.com', '.whatsapp.com'];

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
        const base = { channel: 'WHATSAPP' as const, externalId: `+${m.from}`, providerMessageId: m.id };
        if (m.type === 'text' && typeof m.text?.body === 'string') {
          out.push({ ...base, text: m.text.body.trim() || null });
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

export function createWhatsAppAdapter(getConfig: () => WhatsAppConfig = envConfig, fetchImpl: FetchLike = (u, i) => fetch(u, i)): ChannelAdapter {
  const need = () => {
    const c = getConfig();
    if (!c.accessToken) throw new Error('WHATSAPP_ACCESS_TOKEN is not set');
    return { token: c.accessToken, phoneNumberId: c.phoneNumberId, version: c.graphVersion || DEFAULT_GRAPH_VERSION };
  };
  return {
    channel: 'WHATSAPP',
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
      if (url.protocol !== 'https:' || !MEDIA_HOST_SUFFIXES.some((s) => url.hostname.endsWith(s))) throw new Error('Refusing to download from a non-Meta address');
      // Step 2: the bytes.
      const res = await fetchImpl(url.toString(), { headers: auth, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`WhatsApp file download failed (${res.status})`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BYTES) throw new Error('The WhatsApp file is too large');
      return buf;
    },
    async send(externalId, text) {
      const { token, phoneNumberId, version } = need();
      if (!phoneNumberId) throw new Error('WHATSAPP_PHONE_NUMBER_ID is not set');
      const res = await fetchImpl(`https://${GRAPH_HOST}/${version}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: externalId.replace(/\D/g, ''),
          type: 'text',
          text: { body: text.slice(0, MAX_REPLY), preview_url: false },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        // Meta's error code is useful (131047 = more than 24 hours since the person last wrote, 190 = expired token); the text is not logged.
        const body = (await res.json().catch(() => null)) as { error?: { code?: number } } | null;
        throw new Error(`WhatsApp refused the message (${res.status}${body?.error?.code ? `, code ${body.error.code}` : ''})`);
      }
    },
  };
}

export const whatsappAdapter = createWhatsAppAdapter();
registerAdapter(whatsappAdapter);
