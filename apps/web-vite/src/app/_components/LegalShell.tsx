import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { LEGAL_CONFIGURED, LEGAL_UPDATED } from '../_lib/legal';

/** Public document layout (privacy policy, data deletion). No login, no navigation shell; same card style as the login pages. */
export function LegalShell({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  return (
    <div className="min-h-screen px-4 py-10">
      <div className="mx-auto w-full max-w-3xl">
        <Link to="/login" className="mb-6 flex flex-col items-center text-center">
          <img src="/logo-mark.png" alt="" width={64} height={64} className="mb-3 h-16 w-16" />
          <span className="text-xl font-bold text-primary-800">Expense Tracker</span>
        </Link>
        <main className="rounded-3xl border border-slate-200/70 bg-white p-6 shadow-card sm:p-9">
          {import.meta.env.DEV && !LEGAL_CONFIGURED && (
            <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              Draft: set VITE_LEGAL_COMPANY_NAME and VITE_LEGAL_CONTACT_EMAIL before this page is published.
            </div>
          )}
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">{title}</h1>
          <p className="mt-1 text-xs text-slate-400">Last updated {LEGAL_UPDATED}</p>
          <p className="mt-4 text-sm leading-relaxed text-slate-600">{intro}</p>
          <div className="mt-6 space-y-7">{children}</div>
        </main>
        <nav className="mt-6 flex justify-center gap-5 text-xs text-slate-500" aria-label="Legal">
          <Link to="/privacy" className="hover:text-primary-700">Privacy Policy</Link>
          <Link to="/data-deletion" className="hover:text-primary-700">Data deletion</Link>
          <Link to="/login" className="hover:text-primary-700">Log in</Link>
        </nav>
      </div>
    </div>
  );
}

export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      <div className="mt-2 space-y-2 text-sm leading-relaxed text-slate-600">{children}</div>
    </section>
  );
}

export function LegalList({ children }: { children: ReactNode }) {
  return <ul className="list-disc space-y-1.5 pl-5">{children}</ul>;
}
