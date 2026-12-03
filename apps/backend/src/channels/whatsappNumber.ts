// The company's WhatsApp Business number, for the "Open WhatsApp" button on the connected-channels screen.
// It is public (it is the number employees message), but it is read on the server so the employee never needs, and
// the app never sees, a Meta credential.
//
// Source, in order:
//   1. WHATSAPP_BUSINESS_NUMBER  digits with country code, for example 919876543210 (optional override)
//   2. Meta: the display number of WHATSAPP_PHONE_NUMBER_ID, read once with the server's own token and cached.
// When neither works the screen falls back to "send the code to the company WhatsApp number".

const CACHE_MS = 6 * 60 * 60 * 1000;
const FAILED_RETRY_MS = 60 * 1000;
const TIMEOUT_MS = 8_000;

let cache: { digits: string | null; at: number } | null = null;

/** Keeps digits only: "+1 555-191-7713" becomes "15551917713". Returns null unless it looks like a phone number. */
export function digitsOf(value: string | undefined | null): string | null {
  const d = (value ?? '').replace(/\D/g, '');
  return d.length >= 8 && d.length <= 15 ? d : null;
}

/** The link that opens WhatsApp to the company number with the message already typed. */
export function whatsappLinkUrl(digits: string, message: string): string {
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

/** The message the employee sends. The code is inside it, and the linking step finds it there. */
export const linkMessage = (formattedCode: string) => `Link my Expense Tracker account: ${formattedCode}`;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export async function whatsappBusinessNumber(env: NodeJS.ProcessEnv = process.env, fetchImpl: FetchLike = (u, i) => fetch(u, i), now = Date.now()): Promise<string | null> {
  const fixed = digitsOf(env.WHATSAPP_BUSINESS_NUMBER);
  if (fixed) return fixed;
  const token = env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!token || !phoneNumberId) return null;
  if (cache && now - cache.at < (cache.digits ? CACHE_MS : FAILED_RETRY_MS)) return cache.digits;
  let digits: string | null = null;
  try {
    const version = env.WHATSAPP_GRAPH_VERSION?.trim() || 'v25.0';
    const res = await fetchImpl(`https://graph.facebook.com/${version}/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) digits = digitsOf(((await res.json().catch(() => null)) as { display_phone_number?: string } | null)?.display_phone_number);
  } catch {
    /* the screen has a fallback; a failed lookup is retried in a minute */
  }
  cache = { digits, at: now };
  return digits;
}

/** For tests. */
export const resetWhatsappNumberCache = () => {
  cache = null;
};
