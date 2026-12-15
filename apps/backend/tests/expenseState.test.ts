import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { taxProblem, isValidGstin } from '@repo/validators';
import { canEdit, canTransition, keyFieldsChanged, statusAfterEdit, type ExpenseStatus } from '../src/expenseState';

describe('expense state machine', () => {
  it('allows only the documented transitions', () => {
    assert.ok(canTransition('DRAFT', 'PENDING_APPROVAL'));
    assert.ok(canTransition('DRAFT', 'WITHDRAWN'));
    assert.ok(canTransition('PENDING_APPROVAL', 'APPROVED'));
    assert.ok(canTransition('PENDING_MANAGER_APPROVAL', 'PENDING_FINANCE_APPROVAL'));
    assert.ok(!canTransition('PENDING_MANAGER_APPROVAL', 'APPROVED'));
    assert.ok(canTransition('PENDING_FINANCE_APPROVAL', 'APPROVED'));
    assert.ok(canTransition('PENDING_APPROVAL', 'NEEDS_CLARIFICATION'));
    assert.ok(canTransition('NEEDS_CLARIFICATION', 'PENDING_APPROVAL'));
    assert.ok(!canTransition('DRAFT', 'APPROVED'), 'a draft cannot skip approval');
    assert.ok(!canTransition('NEEDS_CLARIFICATION', 'APPROVED'));
  });
  it('final states go nowhere and cannot be edited', () => {
    for (const s of ['APPROVED', 'REJECTED', 'WITHDRAWN'] as ExpenseStatus[]) {
      assert.ok(!canEdit(s));
      for (const t of ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'WITHDRAWN'] as ExpenseStatus[]) {
        assert.ok(!canTransition(s, t), `${s} -> ${t}`);
      }
    }
  });
  it('editing keeps a draft a draft and re-submits a clarification request', () => {
    assert.equal(statusAfterEdit('DRAFT'), 'DRAFT');
    assert.equal(statusAfterEdit('PENDING_APPROVAL'), 'PENDING_APPROVAL');
    assert.equal(statusAfterEdit('NEEDS_CLARIFICATION'), 'PENDING_APPROVAL');
  });
  it('knows which fields are key fields', () => {
    assert.ok(keyFieldsChanged(['amountMinor']));
    assert.ok(keyFieldsChanged(['businessPurpose', 'merchant']));
    assert.ok(!keyFieldsChanged(['businessPurpose', 'projectRef']));
  });
});

describe('tax consistency', () => {
  it('accepts consistent combinations', () => {
    assert.equal(taxProblem({ amountMinor: 11800, taxCgstMinor: 900, taxSgstMinor: 900, taxTotalMinor: 1800 }), null);
    assert.equal(taxProblem({ amountMinor: 11800, taxIgstMinor: 1800 }), null);
    assert.equal(taxProblem({ amountMinor: 11800, taxTotalMinor: 1800 }), null);
    assert.equal(taxProblem({ amountMinor: 11800 }), null);
  });
  it('rejects IGST together with CGST/SGST, a wrong total, and tax above the amount', () => {
    assert.match(taxProblem({ amountMinor: 11800, taxIgstMinor: 1800, taxCgstMinor: 900 })!, /either CGST and SGST/);
    assert.match(taxProblem({ amountMinor: 11800, taxCgstMinor: 900, taxSgstMinor: 900, taxTotalMinor: 1700 })!, /must equal/);
    assert.match(taxProblem({ amountMinor: 1000, taxTotalMinor: 2000 })!, /more than the amount/);
  });
});

describe('GSTIN', () => {
  it('accepts a valid GSTIN and rejects bad shape or check character', () => {
    assert.ok(isValidGstin('27AAPFU0939F1ZV'));
    assert.ok(isValidGstin(' 27aapfu0939f1zv '));
    assert.ok(!isValidGstin('27AAPFU0939F1ZX'), 'wrong check character');
    assert.ok(!isValidGstin('27AAPFU0939F1Z'), 'too short');
    assert.ok(!isValidGstin(''));
  });
});
