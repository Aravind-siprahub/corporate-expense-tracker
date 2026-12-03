// Who the public privacy and data-deletion pages speak for. Set both in the web build's environment
// (Vercel project settings, or apps/web-vite/.env.local for local runs):
//   VITE_LEGAL_COMPANY_NAME   the legal name of the company that runs this service
//   VITE_LEGAL_CONTACT_EMAIL  a monitored mailbox for privacy and deletion requests
// Until they are set the pages show the bracketed text below, and in development a warning banner.
const clean = (v: string | undefined) => v?.trim() || '';

export const LEGAL_COMPANY = clean(import.meta.env.VITE_LEGAL_COMPANY_NAME) || '[Add company legal name]';
export const LEGAL_EMAIL = clean(import.meta.env.VITE_LEGAL_CONTACT_EMAIL) || '[Add privacy contact email]';
export const LEGAL_CONFIGURED = Boolean(clean(import.meta.env.VITE_LEGAL_COMPANY_NAME) && clean(import.meta.env.VITE_LEGAL_CONTACT_EMAIL));
export const LEGAL_UPDATED = '3 December 2026';
