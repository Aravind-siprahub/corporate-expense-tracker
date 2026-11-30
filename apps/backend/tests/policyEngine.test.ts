import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, inr, type ExpenseFacts, type PolicyRule } from '../src/policyEngine';

let n = 0;
const rule = (over: Partial<PolicyRule> & Pick<PolicyRule, 'type' | 'params'>): PolicyRule => ({
  id: `r${++n}`,
  name: `Rule ${n}`,
  severity: 'WARN',
  glAccountId: null,
  active: true,
  version: 1,
  ...over,
});
const facts = (over: Partial<ExpenseFacts> = {}): ExpenseFacts => ({
  amountMinor: 100_000,
  expenseDate: '2026-11-20',
  merchant: 'Taxi Co',
  supplierGstin: null,
  receiptCount: 0,
  accountChain: [],
  others: [],
  ...over,
});
const codes = (rules: PolicyRule[], f: ExpenseFacts) => evaluate(rules, f).violations.map((v) => v.code);

describe('money formatting', () => {
  it('uses Indian grouping and drops zero paise', () => {
    assert.equal(inr(100_000), '₹1,000');
    assert.equal(inr(12_345_650), '₹1,23,456.50');
    assert.equal(inr(5), '₹0.05');
  });
});

describe('policy engine', () => {
  it('with no rules, everything passes', () => {
    const ev = evaluate([], facts());
    assert.deepEqual(ev.violations, []);
    assert.equal(ev.blocked, false);
    assert.equal(ev.needsReview, false);
  });

  describe('per-expense limit', () => {
    const r = rule({ type: 'PER_EXPENSE_LIMIT', params: { maxAmountMinor: 100_000 } });
    it('is strict: exactly the limit is fine, one paisa over is not', () => {
      assert.deepEqual(codes([r], facts({ amountMinor: 100_000 })), []);
      assert.deepEqual(codes([r], facts({ amountMinor: 100_001 })), ['PER_EXPENSE_LIMIT_EXCEEDED']);
    });
    it('the message names the rule and both amounts in rupees', () => {
      const [v] = evaluate([r], facts({ amountMinor: 120_000 })).violations;
      assert.match(v.message, /₹1,000/);
      assert.match(v.message, /₹1,200/);
      assert.ok(v.message.startsWith(r.name));
    });
    it('records the rule version and a snapshot of the rule', () => {
      const [v] = evaluate([{ ...r, version: 7 }], facts({ amountMinor: 200_000 })).violations;
      assert.equal(v.policyVersion, 7);
      assert.deepEqual(v.ruleSnapshot.params, { maxAmountMinor: 100_000 });
    });
  });

  describe('scope by account', () => {
    const r = rule({ type: 'PER_EXPENSE_LIMIT', params: { maxAmountMinor: 100 }, glAccountId: 'meals' });
    it('applies only to that account', () => {
      assert.deepEqual(codes([r], facts({ accountChain: ['fuel'] })), []);
      assert.deepEqual(codes([r], facts({ accountChain: [] })), []);
      assert.equal(codes([r], facts({ accountChain: ['meals'] })).length, 1);
    });
    it('also applies to sub-accounts (the chain includes parents)', () => {
      assert.equal(codes([r], facts({ accountChain: ['client-meals', 'meals'] })).length, 1);
    });
  });

  describe('daily limit', () => {
    const r = rule({ type: 'DAILY_LIMIT', params: { maxAmountMinor: 150_000 } });
    const other = (over = {}) => ({ id: 'o1', expenseDate: '2026-11-20', amountMinor: 60_000, merchant: 'X', accountChain: [] as string[], ...over });
    it('adds the same person\'s other expenses on that day', () => {
      assert.deepEqual(codes([r], facts({ amountMinor: 90_000, others: [other()] })), [], 'exactly the limit');
      assert.deepEqual(codes([r], facts({ amountMinor: 90_001, others: [other()] })), ['DAILY_LIMIT_EXCEEDED']);
    });
    it('ignores other days', () => {
      assert.deepEqual(codes([r], facts({ amountMinor: 100_000, others: [other({ expenseDate: '2026-11-19', amountMinor: 900_000 })] })), []);
    });
    it('a scoped daily limit counts only expenses in that scope', () => {
      const scoped = rule({ type: 'DAILY_LIMIT', params: { maxAmountMinor: 150_000 }, glAccountId: 'meals' });
      const f = facts({ amountMinor: 100_000, accountChain: ['meals'], others: [other({ amountMinor: 900_000, accountChain: ['fuel'] })] });
      assert.deepEqual(codes([scoped], f), []);
      const g = facts({ amountMinor: 100_000, accountChain: ['meals'], others: [other({ amountMinor: 900_000, accountChain: ['meals'] })] });
      assert.deepEqual(codes([scoped], g), ['DAILY_LIMIT_EXCEEDED']);
    });
  });

  describe('receipt and GST requirements', () => {
    it('receipt required above a threshold (strictly above)', () => {
      const r = rule({ type: 'RECEIPT_REQUIRED_ABOVE', params: { aboveMinor: 20_000 } });
      assert.deepEqual(codes([r], facts({ amountMinor: 20_000 })), []);
      assert.deepEqual(codes([r], facts({ amountMinor: 20_001 })), ['RECEIPT_REQUIRED']);
      assert.deepEqual(codes([r], facts({ amountMinor: 50_000, receiptCount: 1 })), []);
    });
    it('GSTIN required above a threshold', () => {
      const r = rule({ type: 'GST_REQUIRED_ABOVE', params: { aboveMinor: 50_000 } });
      assert.deepEqual(codes([r], facts({ amountMinor: 50_000 })), []);
      assert.deepEqual(codes([r], facts({ amountMinor: 50_001 })), ['GST_REQUIRED']);
      assert.deepEqual(codes([r], facts({ amountMinor: 90_000, supplierGstin: '27AAPFU0939F1ZV' })), []);
    });
  });

  describe('approval threshold', () => {
    const r = rule({ type: 'APPROVAL_THRESHOLD', params: { aboveMinor: 500_000 }, severity: 'REQUIRE_REVIEW' });
    it('is reported as a threshold, not as a violation', () => {
      const under = evaluate([r], facts({ amountMinor: 500_000 }));
      assert.deepEqual(under.violations, []);
      assert.equal(under.thresholds[0].exceeded, false);
      const over = evaluate([r], facts({ amountMinor: 500_001 }));
      assert.deepEqual(over.violations, []);
      assert.equal(over.thresholds[0].exceeded, true);
      assert.equal(over.thresholds[0].aboveMinor, 500_000);
    });
  });

  describe('duplicate window', () => {
    const r = rule({ type: 'DUPLICATE_WINDOW', params: { days: 3 } });
    const dup = (over = {}) => ({ id: 'd1', expenseDate: '2026-11-18', amountMinor: 100_000, merchant: 'taxi co ', accountChain: [] as string[], ...over });
    it('flags the same merchant (any case) and amount within the window, either side', () => {
      assert.deepEqual(codes([r], facts({ others: [dup()] })), ['POSSIBLE_DUPLICATE']);
      assert.deepEqual(codes([r], facts({ others: [dup({ expenseDate: '2026-11-23' })] })), ['POSSIBLE_DUPLICATE']);
    });
    it('does not flag outside the window, or a different amount or merchant', () => {
      assert.deepEqual(codes([r], facts({ others: [dup({ expenseDate: '2026-11-16' })] })), []);
      assert.deepEqual(codes([r], facts({ others: [dup({ amountMinor: 100_001 })] })), []);
      assert.deepEqual(codes([r], facts({ others: [dup({ merchant: 'Other' })] })), []);
    });
  });

  describe('severity and switches', () => {
    it('blocked and needsReview follow the strongest severity', () => {
      const warn = rule({ type: 'PER_EXPENSE_LIMIT', params: { maxAmountMinor: 1 }, severity: 'WARN' });
      const review = rule({ type: 'PER_EXPENSE_LIMIT', params: { maxAmountMinor: 1 }, severity: 'REQUIRE_REVIEW' });
      const block = rule({ type: 'PER_EXPENSE_LIMIT', params: { maxAmountMinor: 1 }, severity: 'BLOCK' });
      assert.deepEqual([evaluate([warn], facts()).needsReview, evaluate([warn], facts()).blocked], [false, false]);
      assert.deepEqual([evaluate([review], facts()).needsReview, evaluate([review], facts()).blocked], [true, false]);
      assert.deepEqual([evaluate([block], facts()).needsReview, evaluate([block], facts()).blocked], [true, true]);
    });
    it('inactive rules are ignored; several rules can fire at once', () => {
      const off = rule({ type: 'PER_EXPENSE_LIMIT', params: { maxAmountMinor: 1 }, active: false });
      const a = rule({ type: 'PER_EXPENSE_LIMIT', params: { maxAmountMinor: 1 } });
      const b = rule({ type: 'GST_REQUIRED_ABOVE', params: { aboveMinor: 1 } });
      assert.deepEqual(codes([off], facts()), []);
      assert.deepEqual(codes([off, a, b], facts()), ['PER_EXPENSE_LIMIT_EXCEEDED', 'GST_REQUIRED']);
    });
  });
});
