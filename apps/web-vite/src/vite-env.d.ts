/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Address of the API, for example https://your-api.onrender.com (no trailing slash). */
  readonly VITE_API_URL?: string;
  /** Legal name shown on the public privacy and data-deletion pages. */
  readonly VITE_LEGAL_COMPANY_NAME?: string;
  /** Mailbox for privacy and deletion requests, shown on the same pages. */
  readonly VITE_LEGAL_CONTACT_EMAIL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
