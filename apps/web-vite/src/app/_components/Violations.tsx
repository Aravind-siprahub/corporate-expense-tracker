import { SEVERITY_BADGE, SEVERITY_LABEL, type Violation } from '../_lib/policy';

/** The company rules an expense broke, each with its severity. */
export function ViolationList({ items }: { items: Violation[] }) {
  return (
    <ul className="space-y-2">
      {items.map((v, i) => (
        <li key={i} className="flex items-start gap-2 text-sm">
          <span className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${SEVERITY_BADGE[v.severity]}`}>
            {SEVERITY_LABEL[v.severity]}
          </span>
          <span className="text-slate-700">
            {v.message} <span className="text-xs text-slate-400">(rule version {v.policyVersion})</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
