import type { Expense } from './types';

// The Expense History screen asks the server to filter, sort, search and page. A server that has not been updated yet
// ignores those options and sends back every expense (without `totalCount`). This file recognises that case and does the
// same work on the full list, so the filters give the right rows and totals either way. When the server does support
// them, its answer is used as it is.

export interface ExpenseListResponse {
  totalPaise: number;
  totalCount?: number;
  page?: number;
  limit?: number;
  totalPages?: number;
  items: Expense[];
}

export interface ListQuery {
  paymentMethod?: string;
  paymentMethodId?: string;
  q?: string;
  sortBy?: string;
  sortOrder?: string;
  page: number;
  limit: number;
}

export interface ListView {
  items: Expense[];
  totalPaise: number;
  totalCount: number;
  totalPages: number;
}

/** True when the server applied the options itself (it reports `totalCount`). */
export const serverHandledQuery = (r: ExpenseListResponse) => r.totalCount !== undefined;

/** Does the expense match the search text? Note, category, person, amount ("1500", "₹1,500.50") and your own card nickname. */
export function matchesSearch(e: Expense, text: string): boolean {
  const term = text.trim().toLowerCase();
  if (!term) return true;
  const hay = [e.note, e.category, e.by, e.paymentMethodLabel].map((s) => (s ?? '').toLowerCase());
  if (hay.some((s) => s.includes(term))) return true;
  const digits = term.replace(/[₹,\s]/g, '');
  if (/^\d+(\.\d{1,2})?$/.test(digits)) return e.amountPaise === Math.round(Number(digits) * 100);
  return false;
}

export function applyListQuery(resp: ExpenseListResponse, q: ListQuery): ListView {
  if (serverHandledQuery(resp)) {
    const totalCount = resp.totalCount ?? resp.items.length;
    return {
      items: resp.items,
      totalPaise: resp.totalPaise,
      totalCount,
      totalPages: resp.totalPages ?? Math.max(1, Math.ceil(totalCount / q.limit)),
    };
  }

  let rows = resp.items.map((e, i) => ({ e, i }));
  if (q.paymentMethod) rows = rows.filter((r) => r.e.paymentMethod === q.paymentMethod);
  if (q.paymentMethodId) rows = rows.filter((r) => r.e.paymentMethodId === q.paymentMethodId);
  if (q.q?.trim()) rows = rows.filter((r) => matchesSearch(r.e, q.q!));

  const dir = q.sortOrder === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    const byField =
      q.sortBy === 'amount'
        ? a.e.amountPaise - b.e.amountPaise
        : a.e.date < b.e.date
          ? -1
          : a.e.date > b.e.date
            ? 1
            : 0;
    if (byField !== 0) return byField * dir;
    // Ties keep the server's order (newest entry first); for amount sorting the newest date comes first as on the server.
    if (q.sortBy === 'amount' && a.e.date !== b.e.date) return a.e.date < b.e.date ? 1 : -1;
    return dir === 1 ? b.i - a.i : a.i - b.i;
  });

  const totalPaise = rows.reduce((sum, r) => sum + r.e.amountPaise, 0);
  const totalCount = rows.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / q.limit));
  const start = (Math.min(Math.max(1, q.page), totalPages) - 1) * q.limit;
  return { items: rows.slice(start, start + q.limit).map((r) => r.e), totalPaise, totalCount, totalPages };
}
