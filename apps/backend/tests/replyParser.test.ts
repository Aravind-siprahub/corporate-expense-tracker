import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, parseDateInput, parsePaymentMethod, parseReply } from '../src/pipeline/replyParser';

describe('chat replies', () => {
  it('understands yes and no in plain English and Hinglish, ignoring case and punctuation', () => {
    for (const t of ['YES', 'yes', 'Y', 'ok', 'Okay.', 'confirm', 'submit', 'haan', 'Yes!']) assert.equal(parseReply(t).kind, 'YES', t);
    for (const t of ['no', 'NO', 'n', 'cancel', 'discard', 'nahi', 'No.']) assert.equal(parseReply(t).kind, 'NO', t);
  });
  it('does not mistake sentences for yes or no', () => {
    assert.equal(parseReply('yes please add lunch too').kind, 'OTHER');
    assert.equal(parseReply('no idea what this is').kind, 'OTHER');
    assert.equal(parseReply('').kind, 'OTHER');
    assert.equal(parseReply('   ').kind, 'OTHER');
  });
  it('knows status and help', () => {
    assert.equal(parseReply('status').kind, 'STATUS');
    assert.equal(parseReply('Status!').kind, 'STATUS');
    for (const t of ['help', 'Hi', 'hello', '?']) assert.equal(parseReply(t).kind, 'HELP', t);
  });
  it('reads a bare amount', () => {
    assert.deepEqual(parseReply('450'), { kind: 'AMOUNT', amountMinor: 45_000 });
    assert.deepEqual(parseReply('₹1,250.50'), { kind: 'AMOUNT', amountMinor: 125_050 });
    assert.deepEqual(parseReply('Rs. 99'), { kind: 'AMOUNT', amountMinor: 9_900 });
    assert.deepEqual(parseReply('450/-'), { kind: 'AMOUNT', amountMinor: 45_000 });
    assert.equal(parseReply('0').kind, 'OTHER');
    assert.equal(parseReply('99999999999').kind, 'OTHER', 'more than the allowed maximum');
  });
  it('reads "field value" corrections', () => {
    assert.deepEqual(parseReply('amount 520'), { kind: 'CORRECTION', field: 'amount', value: '520' });
    assert.deepEqual(parseReply('Merchant: Sharma Cabs'), { kind: 'CORRECTION', field: 'merchant', value: 'Sharma Cabs' });
    assert.deepEqual(parseReply('purpose - client visit in Pune'), { kind: 'CORRECTION', field: 'purpose', value: 'client visit in Pune' });
    assert.deepEqual(parseReply('date yesterday'), { kind: 'CORRECTION', field: 'date', value: 'yesterday' });
    assert.deepEqual(parseReply('account 6100'), { kind: 'CORRECTION', field: 'account', value: '6100' });
    assert.deepEqual(parseReply('paid by cash'), { kind: 'CORRECTION', field: 'paidby', value: 'cash' });
    assert.equal(parseReply('amount').kind, 'OTHER', 'a field with no value is not a correction');
  });
});

describe('amounts', () => {
  it('parses rupee amounts to paise and rejects nonsense', () => {
    assert.equal(parseAmount('520'), 52_000);
    assert.equal(parseAmount('₹ 1,00,000'), 10_000_000);
    assert.equal(parseAmount('12.5'), 1_250);
    assert.equal(parseAmount('abc'), null);
    assert.equal(parseAmount('-5'), null);
    assert.equal(parseAmount('12.345'), null, 'at most 2 decimals');
  });
});

describe('dates typed in a chat (day first, as in India)', () => {
  const today = '2026-11-30';
  it('today, yesterday and the day before', () => {
    assert.equal(parseDateInput('today', today), '2026-11-30');
    assert.equal(parseDateInput('Yesterday', today), '2026-11-29');
    assert.equal(parseDateInput('day before yesterday', today), '2026-11-28');
  });
  it('numeric forms read day first', () => {
    assert.equal(parseDateInput('28/11', today), '2026-11-28');
    assert.equal(parseDateInput('3/11/2026', today), '2026-11-03', '3 November, not 11 March');
    assert.equal(parseDateInput('28-11-26', today), '2026-11-28');
    assert.equal(parseDateInput('2026-11-20', today), '2026-11-20');
  });
  it('month names', () => {
    assert.equal(parseDateInput('28 nov', today), '2026-11-28');
    assert.equal(parseDateInput('28th November', today), '2026-11-28');
    assert.equal(parseDateInput('nov 5', today), '2026-11-05');
    assert.equal(parseDateInput('5 Oct 2025', today), '2025-10-05');
  });
  it('a date with no year that would be in the future means last year', () => {
    assert.equal(parseDateInput('15 dec', today), '2025-12-15');
    assert.equal(parseDateInput('29/2', '2026-03-01'), null, '29 February does not exist in 2026');
  });
  it('rejects things that are not dates', () => {
    for (const v of ['', 'soon', '31/2', '99/99', '32 nov', 'tomorrow']) assert.equal(parseDateInput(v, today), null, v);
  });
});

describe('payment methods', () => {
  it('maps common words', () => {
    assert.equal(parsePaymentMethod('Cash'), 'CASH');
    assert.equal(parsePaymentMethod('GPay'), 'UPI');
    assert.equal(parsePaymentMethod('debit card'), 'CARD');
    assert.equal(parsePaymentMethod('NEFT'), 'BANK_TRANSFER');
    assert.equal(parsePaymentMethod('company card'), 'COMPANY_CARD');
    assert.equal(parsePaymentMethod('bitcoin'), null);
  });
});
