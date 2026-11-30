export type PolicyType =
  | 'PER_EXPENSE_LIMIT'
  | 'DAILY_LIMIT'
  | 'RECEIPT_REQUIRED_ABOVE'
  | 'GST_REQUIRED_ABOVE'
  | 'APPROVAL_THRESHOLD'
  | 'DUPLICATE_WINDOW';
export type PolicySeverity = 'WARN' | 'REQUIRE_REVIEW' | 'BLOCK';

export interface Policy {
  id: string;
  name: string;
  type: PolicyType;
  params: Record<string, number>;
  severity: PolicySeverity;
  glAccountId: string | null;
  glAccount: { code: string; name: string } | null;
  active: boolean;
  version: number;
}

export interface Violation {
  policyName: string;
  policyVersion: number;
  code: string;
  message: string;
  severity: PolicySeverity;
}

/** How each rule type is shown and which single number it needs. No default values: the company decides. */
export const POLICY_TYPES: Record<
  PolicyType,
  { label: string; field: 'maxAmountMinor' | 'aboveMinor' | 'days'; unit: 'rupees' | 'days'; valueLabel: string; help: string }
> = {
  PER_EXPENSE_LIMIT: {
    label: 'Limit per expense',
    field: 'maxAmountMinor',
    unit: 'rupees',
    valueLabel: 'Maximum amount (₹)',
    help: 'An expense above this amount breaks the rule. An amount equal to the limit is fine.',
  },
  DAILY_LIMIT: {
    label: 'Limit per person per day',
    field: 'maxAmountMinor',
    unit: 'rupees',
    valueLabel: 'Maximum per day (₹)',
    help: "A person's expenses dated the same day add up; going above this breaks the rule.",
  },
  RECEIPT_REQUIRED_ABOVE: {
    label: 'Receipt required above an amount',
    field: 'aboveMinor',
    unit: 'rupees',
    valueLabel: 'Receipt needed above (₹)',
    help: 'Receipt upload is not available yet, so until it is, this flags every expense above the amount.',
  },
  GST_REQUIRED_ABOVE: {
    label: 'Supplier GSTIN required above an amount',
    field: 'aboveMinor',
    unit: 'rupees',
    valueLabel: 'GSTIN needed above (₹)',
    help: 'An expense above this amount needs the supplier GSTIN.',
  },
  APPROVAL_THRESHOLD: {
    label: 'Manager approval above an amount',
    field: 'aboveMinor',
    unit: 'rupees',
    valueLabel: 'Manager approves above (₹)',
    help: 'Above this amount a manager must approve. Applied when approvals are switched on.',
  },
  DUPLICATE_WINDOW: {
    label: 'Possible duplicate (same merchant and amount)',
    field: 'days',
    unit: 'days',
    valueLabel: 'Days either side',
    help: 'Flags an expense with the same merchant and amount as another of yours within this many days.',
  },
};

export const SEVERITY_LABEL: Record<PolicySeverity, string> = {
  WARN: 'Warn',
  REQUIRE_REVIEW: 'Needs review',
  BLOCK: 'Block submission',
};
export const SEVERITY_HELP: Record<PolicySeverity, string> = {
  WARN: 'The expense is submitted and the warning is shown.',
  REQUIRE_REVIEW: 'The expense is submitted, but a person must review it (never approved automatically).',
  BLOCK: 'The expense cannot be submitted until it is fixed.',
};
export const SEVERITY_BADGE: Record<PolicySeverity, string> = {
  WARN: 'bg-amber-50 text-amber-800 ring-amber-200',
  REQUIRE_REVIEW: 'bg-violet-50 text-violet-700 ring-violet-200',
  BLOCK: 'bg-rose-50 text-rose-700 ring-rose-200',
};
