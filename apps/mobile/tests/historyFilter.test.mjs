import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyListQuery, matchesSearch } from '../src/lib/historyFilter.ts';

// What an OLD server returns: every expense, no totalCount, filter options ignored (server order: newest first).
const row = (id, amountPaise, paymentMethod, category, date, note, by = 'Aravind', extra = {}) => ({
  id, amountPaise, paymentMethod, category, categoryId: 'c-' + category, date, note, by, userId: 'u-' + by, ...extra,
});
const items = [
  row('1', 392000, 'CARD', 'Shopping', '2026-11-19', 'Clothes', 'Aravind', { paymentMethodId: 'hdfc', paymentMethodLabel: 'HDFC Credit ••1111' }),
  row('2', 20000, 'CASH', 'Medical', '2026-11-19', 'Cold medicine'),
  row('3', 1500000, 'UPI', 'EMI & Loans', '2026-11-19', 'Scooter and laptop'),
  row('4', 160000, 'CASH', 'Transport', '2026-11-18', 'Petrol', 'Sandra'),
  row('5', 99900, 'CARD', 'Entertainment', '2026-11-02', 'Movie', 'Aravind', { paymentMethodId: 'sbi', paymentMethodLabel: 'SBI Debit ••2222' }),
  row('6', 500000, 'BANK_TRANSFER', 'Rent', '2026-11-01', 'Rent'),
  row('7', 45000, 'UPI', 'Groceries', '2026-10-05', 'Milk', 'Sandra'),
];
const old = { totalPaise: items.reduce((s, e) => s + e.amountPaise, 0), items };
const q = (over = {}) => applyListQuery(old, { sortBy: 'date', sortOrder: 'desc', page: 1, limit: 25, ...over });

test('All methods: nothing is filtered out', () => {
  const v = q();
  assert.equal(v.totalCount, 7);
  assert.equal(v.totalPaise, old.totalPaise);
});

for (const [mode, count, total] of [['CASH', 2, 180000], ['UPI', 2, 1545000], ['CARD', 2, 491900], ['BANK_TRANSFER', 1, 500000]]) {
  test(`${mode}: only ${mode} rows and the Total follows the filter`, () => {
    const v = q({ paymentMethod: mode });
    assert.equal(v.items.length, count);
    assert.ok(v.items.every((e) => e.paymentMethod === mode));
    assert.equal(v.totalCount, count);
    assert.equal(v.totalPaise, total);
  });
}

test('one saved card only', () => {
  const v = q({ paymentMethodId: 'hdfc' });
  assert.deepEqual(v.items.map((e) => e.id), ['1']);
  assert.equal(v.totalPaise, 392000);
});

test('payment mode + search + sort together', () => {
  assert.deepEqual(q({ paymentMethod: 'CASH', q: 'petrol' }).items.map((e) => e.id), ['4']);
  assert.deepEqual(q({ paymentMethod: 'CARD', sortBy: 'amount', sortOrder: 'asc' }).items.map((e) => e.id), ['5', '1']);
  assert.deepEqual(q({ paymentMethod: 'UPI', sortBy: 'amount', sortOrder: 'desc' }).items.map((e) => e.id), ['3', '7']);
});

test('a filter that matches nothing gives no rows and a ₹0 total', () => {
  const v = q({ paymentMethod: 'CASH', q: 'zzz' });
  assert.equal(v.items.length, 0);
  assert.equal(v.totalPaise, 0);
  assert.equal(v.totalPages, 1);
});

test('search finds note, category, person and amount', () => {
  assert.deepEqual(q({ q: 'SCOOTER' }).items.map((e) => e.id), ['3']);
  assert.deepEqual(q({ q: 'shopping' }).items.map((e) => e.id), ['1']);
  assert.deepEqual(q({ q: 'sandra' }).items.map((e) => e.id), ['4', '7']);
  assert.deepEqual(q({ q: '₹15,000' }).items.map((e) => e.id), ['3']);
  assert.deepEqual(q({ q: '3920' }).items.map((e) => e.id), ['1']);
  assert.deepEqual(q({ q: 'HDFC' }).items.map((e) => e.id), ['1']);
  assert.equal(matchesSearch(items[0], '   '), true);
});

test('sorting by date and by amount', () => {
  assert.deepEqual(q({ sortBy: 'date', sortOrder: 'asc' }).items.map((e) => e.id), ['7', '6', '5', '4', '3', '2', '1'].reverse().reverse());
  assert.deepEqual(q({ sortBy: 'amount', sortOrder: 'desc' }).items.map((e) => e.id).slice(0, 3), ['3', '6', '1']);
  assert.deepEqual(q({ sortBy: 'amount', sortOrder: 'asc' }).items.map((e) => e.id).slice(0, 2), ['2', '7']);
});

test('paging is applied after filtering, and the Total covers every page', () => {
  const many = Array.from({ length: 60 }, (_, i) => row(String(i), 1000 + i, i % 2 ? 'UPI' : 'CASH', 'X', '2026-11-10', 'n' + i));
  const r = { totalPaise: 0, items: many };
  const p1 = applyListQuery(r, { paymentMethod: 'UPI', sortBy: 'date', sortOrder: 'desc', page: 1, limit: 25 });
  const p2 = applyListQuery(r, { paymentMethod: 'UPI', sortBy: 'date', sortOrder: 'desc', page: 2, limit: 25 });
  assert.equal(p1.totalCount, 30);
  assert.equal(p1.totalPages, 2);
  assert.equal(p1.items.length, 25);
  assert.equal(p2.items.length, 5);
  assert.ok([...p1.items, ...p2.items].every((e) => e.paymentMethod === 'UPI'));
  assert.equal(p1.totalPaise, many.filter((e) => e.paymentMethod === 'UPI').reduce((s, e) => s + e.amountPaise, 0));
  assert.equal(p1.totalPaise, p2.totalPaise);
});

test('a server that already filters (reports totalCount) is used as it is', () => {
  const server = { totalPaise: 180000, totalCount: 2, totalPages: 1, page: 1, limit: 25, items: items.filter((e) => e.paymentMethod === 'CASH') };
  const v = applyListQuery(server, { paymentMethod: 'CASH', sortBy: 'date', sortOrder: 'desc', page: 1, limit: 25 });
  assert.equal(v.items, server.items);
  assert.equal(v.totalPaise, 180000);
  assert.equal(v.totalCount, 2);
});
