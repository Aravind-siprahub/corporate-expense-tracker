// The policy engine: plain functions, no database, no AI. Given the company's rules and the facts about one
// expense, it says which rules the expense breaks. Money is integer paise.
//
// Boundaries are strict: "above ₹X" and "limit ₹X" both mean an amount EQUAL to X is fine.
import type { PolicySeverity, PolicyType } from '@repo/validators';

export interface PolicyRule {
  id: string;
  name: string;
  type: PolicyType;
  params: Record<string, number>;
  severity: PolicySeverity;
  /** Applies only to this account or its sub-accounts. null = applies to every expense. */
  glAccountId: string | null;
  active: boolean;
  version: number;
}

/** Another expense by the same person, used for the daily total and for duplicate checks. */
export interface OtherExpense {
  id: string;
  expenseDate: string; // YYYY-MM-DD
  amountMinor: number;
  merchant: string;
  /** The expense's account and all its parents (so scoped rules can match sub-accounts). */
  accountChain: string[];
}

export interface ExpenseFacts {
  amountMinor: number;
  expenseDate: string; // YYYY-MM-DD
  merchant: string;
  supplierGstin: string | null;
  receiptCount: number;
  /** The expense's account and all its parents; empty when no account is chosen. */
  accountChain: string[];
  /** The same person's other live expenses (not withdrawn or rejected), excluding this one. */
  others: OtherExpense[];
}

export interface Violation {
  policyId: string;
  policyName: string;
  policyVersion: number;
  type: PolicyType;
  severity: PolicySeverity;
  code: string;
  message: string;
  ruleSnapshot: { type: PolicyType; params: Record<string, number>; severity: PolicySeverity; glAccountId: string | null };
}

export interface ApprovalThreshold {
  policyId: string;
  policyName: string;
  aboveMinor: number;
  exceeded: boolean;
}

export interface Evaluation {
  violations: Violation[];
  /** Thresholds above which manager approval is needed; used by approval routing. */
  thresholds: ApprovalThreshold[];
  blocked: boolean;
  needsReview: boolean;
}

/** ₹1,23,456.50 (whole rupees without decimals). */
export function inr(paise: number): string {
  const whole = paise % 100 === 0;
  return '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
}

const inScope = (rule: PolicyRule, chain: string[]) => rule.glAccountId === null || chain.includes(rule.glAccountId);

const dayNumber = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);

export function evaluate(rules: PolicyRule[], facts: ExpenseFacts): Evaluation {
  const violations: Violation[] = [];
  const thresholds: ApprovalThreshold[] = [];

  for (const rule of rules) {
    if (!rule.active || !inScope(rule, facts.accountChain)) continue;
    const snapshot = { type: rule.type, params: rule.params, severity: rule.severity, glAccountId: rule.glAccountId };
    const add = (code: string, message: string) =>
      violations.push({
        policyId: rule.id,
        policyName: rule.name,
        policyVersion: rule.version,
        type: rule.type,
        severity: rule.severity,
        code,
        message,
        ruleSnapshot: snapshot,
      });

    switch (rule.type) {
      case 'PER_EXPENSE_LIMIT':
        if (facts.amountMinor > rule.params.maxAmountMinor) {
          add(
            'PER_EXPENSE_LIMIT_EXCEEDED',
            `${rule.name}: the limit is ${inr(rule.params.maxAmountMinor)} per expense, and this one is ${inr(facts.amountMinor)}.`,
          );
        }
        break;
      case 'DAILY_LIMIT': {
        const sameDay = facts.others
          .filter((o) => o.expenseDate === facts.expenseDate && inScope(rule, o.accountChain))
          .reduce((n, o) => n + o.amountMinor, 0);
        const total = sameDay + facts.amountMinor;
        if (total > rule.params.maxAmountMinor) {
          add(
            'DAILY_LIMIT_EXCEEDED',
            `${rule.name}: the limit is ${inr(rule.params.maxAmountMinor)} per day, and the total for that day would be ${inr(total)}.`,
          );
        }
        break;
      }
      case 'RECEIPT_REQUIRED_ABOVE':
        if (facts.amountMinor > rule.params.aboveMinor && facts.receiptCount === 0) {
          add('RECEIPT_REQUIRED', `${rule.name}: a receipt is required for expenses above ${inr(rule.params.aboveMinor)}.`);
        }
        break;
      case 'GST_REQUIRED_ABOVE':
        if (facts.amountMinor > rule.params.aboveMinor && !facts.supplierGstin) {
          add('GST_REQUIRED', `${rule.name}: the supplier's GSTIN is required for expenses above ${inr(rule.params.aboveMinor)}.`);
        }
        break;
      case 'APPROVAL_THRESHOLD':
        thresholds.push({
          policyId: rule.id,
          policyName: rule.name,
          aboveMinor: rule.params.aboveMinor,
          exceeded: facts.amountMinor > rule.params.aboveMinor,
        });
        break;
      case 'DUPLICATE_WINDOW': {
        const merchant = facts.merchant.trim().toLowerCase();
        const dup = facts.others.find(
          (o) =>
            inScope(rule, o.accountChain) &&
            o.amountMinor === facts.amountMinor &&
            o.merchant.trim().toLowerCase() === merchant &&
            Math.abs(dayNumber(o.expenseDate) - dayNumber(facts.expenseDate)) <= rule.params.days,
        );
        if (dup) {
          add(
            'POSSIBLE_DUPLICATE',
            `${rule.name}: you already have an expense of ${inr(dup.amountMinor)} at ${dup.merchant} within ${rule.params.days} day(s) of this date.`,
          );
        }
        break;
      }
    }
  }

  return {
    violations,
    thresholds,
    blocked: violations.some((v) => v.severity === 'BLOCK'),
    needsReview: violations.some((v) => v.severity === 'REQUIRE_REVIEW' || v.severity === 'BLOCK'),
  };
}
