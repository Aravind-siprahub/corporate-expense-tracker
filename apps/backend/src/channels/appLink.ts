// The address of an expense inside the web app, for the "Open expense" link in a chat message.
// It is only produced when a real application address is configured (WEB_URL). A link to localhost would be useless on a
// phone, so without a proper address the message simply has no link.
export function expenseLink(expenseId: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.WEB_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host.endsWith('.local') || host.endsWith('.localhost')) return null;
  return `${url.origin}/expenses/${encodeURIComponent(expenseId)}`;
}
