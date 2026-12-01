import { Link } from 'react-router-dom';
import { Copy } from 'lucide-react';
import { inr } from '../_lib/format';
import type { Duplicates } from '../_lib/expense';

const REASON: Record<string, string> = {
  SAME_FILE: 'the same receipt file',
  SAME_INVOICE: 'the same supplier invoice number',
  SAME_DETAILS: 'the same merchant, amount and date',
};

/** A warning when this expense may already have been claimed. It informs; the company rules decide whether it blocks. */
export function DuplicateNotice({ d }: { d?: Duplicates }) {
  if (!d || (d.items.length === 0 && d.hiddenCount === 0)) return null;
  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-900" role="status">
      <div className="flex items-center gap-2 font-semibold">
        <Copy size={16} /> This may already have been claimed
      </div>
      <ul className="mt-1.5 space-y-1">
        {d.items.map((x) => (
          <li key={x.expenseId}>
            {x.sameSubmitter ? 'You already have' : 'There is already'} an expense with {REASON[x.reason]}:{' '}
            <Link className="font-medium underline" to={`/expenses/${x.expenseId}`}>
              {x.merchant}, {inr(x.amountMinor)}, {x.expenseDate}
            </Link>
          </li>
        ))}
        {d.hiddenCount > 0 && <li>{d.hiddenCount === 1 ? 'Someone else has' : `${d.hiddenCount} other expenses from colleagues have`} a matching claim. Their details are private.</li>}
      </ul>
    </div>
  );
}
