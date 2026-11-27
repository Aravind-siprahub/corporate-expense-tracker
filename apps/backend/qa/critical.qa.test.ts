// Execution of the Critical test cases from docs/QA_TEST_CASES.md that can be run at API / database level.
// Each qa() id matches the test case document. Results and evidence go to docs/qa/evidence/.
import { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { qa, short, startApp, traced, type Ctx, type TestUser } from './qaHelpers';
import { hashCode } from '../src/codes';

let t: Ctx;
let A1: TestUser; // admin of family A
let M1: TestUser; // members of family A
let M2: TestUser;
let X1: TestUser; // admin of a different family
let U0: TestUser; // user with no family
const cat: Record<string, string> = {};
let xCat = ''; // X1's custom category
let xExpenseId = '';
let xIncomeId = '';
let m2ExpenseId = '';

const MONTH = '2026-03';
const D = (day: number) => `2026-03-${String(day).padStart(2, '0')}`;

const expense = (over: Record<string, unknown> = {}) => ({
  amountPaise: 45050,
  categoryId: cat['Groceries'],
  date: D(10),
  paymentMethod: 'UPI',
  note: 'QA expense',
  ...over,
});

before(async () => {
  t = await startApp();
  A1 = await t.register('QA Admin');
  M1 = await t.register('QA Member One');
  M2 = await t.register('QA Member Two');
  X1 = await t.register('QA Other Admin');
  U0 = await t.register('QA No Family');
  await t.createFamily(A1, 'QA Family A');
  await t.join(A1, M1);
  await t.join(A1, M2);
  await t.createFamily(X1, 'QA Family X');
  const cats = await t.call('GET', '/categories', A1.token);
  for (const c of cats.body) cat[c.name] = c.id;
  xCat = (await t.call('POST', '/categories', X1.token, { name: 'QA X Only' })).body.id;
  xExpenseId = (await t.call('POST', '/expenses', X1.token, expense({ categoryId: xCat, note: 'X private' }))).body.id;
  xIncomeId = (await t.call('POST', '/income', X1.token, { type: 'SALARY', amountPaise: 5000000, month: MONTH })).body.id;
  m2ExpenseId = (await t.call('POST', '/expenses', M2.token, expense({ note: 'M2 own', amountPaise: 12300 }))).body.id;
});

after(async () => {
  await t.close();
});

// ───────────────────────── Family, invites, roles ─────────────────────────
describe('FAM, INV and ROLE', () => {
  qa('EXP-FAM-001', 'Create a family: creator becomes admin, 14 default categories', async (ev) => {
    const api = traced(t.call, ev);
    const u = await t.register('QA New Family');
    const r = await api('POST', '/family', u.token, { name: 'Sharma Family' });
    assert.equal(r.status, 201);
    assert.equal(r.body.role, 'ADMIN');
    const cats = await t.call('GET', '/categories', u.token);
    const defaults = cats.body.filter((c: any) => c.isDefault);
    ev.note(`default categories visible: ${defaults.length}`);
    assert.equal(defaults.length, 14);
  });

  qa('EXP-FAM-008', 'Removing a member keeps their past expenses in family totals', async (ev) => {
    const api = traced(t.call, ev);
    const m = await t.register('QA To Remove');
    await t.join(A1, m);
    const e = await api('POST', '/expenses', m.token, expense({ amountPaise: 77700, note: 'remove-test' }));
    assert.equal(e.status, 201);
    const before = (await api('GET', `/expenses?month=${MONTH}&q=remove-test`, A1.token)).body.totalPaise;
    assert.equal((await api('DELETE', `/family/members/${m.id}`, A1.token)).status, 204);
    const row = await t.prisma.familyMember.findFirstOrThrow({ where: { userId: m.id } });
    ev.note(`DB: familyMember.active=${row.active} (row kept)`);
    assert.equal(row.active, false);
    const after = (await api('GET', `/expenses?month=${MONTH}&q=remove-test`, A1.token)).body.totalPaise;
    assert.equal(after, before);
    assert.equal(after, 77700);
    const members = (await api('GET', '/family', A1.token)).body.members.map((x: any) => x.userId);
    assert.ok(!members.includes(m.id), 'removed member not listed');
  });

  qa('EXP-FAM-009', 'A removed member is locked out immediately, even with a valid token', async (ev) => {
    const api = traced(t.call, ev);
    const m = await t.register('QA Locked Out');
    await t.join(A1, m);
    assert.equal((await api('GET', '/expenses', m.token)).status, 200);
    await api('DELETE', `/family/members/${m.id}`, A1.token);
    for (const p of ['/expenses', '/summary', '/family', '/budgets', '/income', '/categories']) {
      const r = await api('GET', p, m.token);
      assert.equal(r.status, 403, `${p} must be 403`);
      assert.equal(r.body.message, 'Create or join a family first');
    }
  });

  qa('EXP-FAM-011', 'A member cannot remove another member', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('DELETE', `/family/members/${M2.id}`, M1.token);
    assert.equal(r.status, 403);
    const row = await t.prisma.familyMember.findFirstOrThrow({ where: { userId: M2.id } });
    assert.equal(row.active, true);
  });

  qa('EXP-INV-001', 'Admin sends an invite: code, 7-day expiry, hash stored', async (ev) => {
    const api = traced(t.call, ev);
    const g = await t.register('QA Guest');
    const r = await api('POST', '/family/invites', A1.token, { email: g.email });
    assert.equal(r.status, 201);
    assert.match(r.body.code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    const days = (new Date(r.body.expiresAt).getTime() - Date.now()) / 86_400_000;
    ev.note(`expires in ${days.toFixed(2)} days`);
    assert.ok(days > 6.99 && days <= 7);
    const row = await t.prisma.invite.findUniqueOrThrow({ where: { id: r.body.id } });
    assert.equal(row.codeHash?.length, 64);
    assert.ok(!JSON.stringify(row).includes(r.body.code.replace('-', '')));
    ev.partial('Email delivery not executed (no mail provider); API, code format, expiry and hashing verified');
  });

  qa('EXP-INV-006', 'Accept an invite with the code', async (ev) => {
    const api = traced(t.call, ev);
    const g = await t.register('QA Joiner');
    const inv = await api('POST', '/family/invites', A1.token, { email: g.email });
    const r = await api('POST', '/invites/accept', g.token, { code: inv.body.code });
    assert.equal(r.status, 200);
    assert.equal(r.body.role, 'MEMBER');
    const row = await t.prisma.invite.findUniqueOrThrow({ where: { id: inv.body.id } });
    ev.note(`DB: invite.status=${row.status}`);
    assert.equal(row.status, 'ACCEPTED');
    assert.equal((await api('GET', '/expenses', g.token)).status, 200);
  });

  qa('EXP-INV-008', 'A link token cannot be used by a different account', async (ev) => {
    const api = traced(t.call, ev);
    const g = await t.register('QA Invitee');
    const inv = await api('POST', '/family/invites', A1.token, { email: g.email });
    const token = new URL(inv.body.joinLink).searchParams.get('token')!;
    const r = await api('POST', '/invites/accept', U0.token, { token });
    assert.equal(r.status, 403);
    assert.match(r.body.message, /different email/);
    const mem = await t.prisma.familyMember.count({ where: { userId: U0.id } });
    assert.equal(mem, 0);
  });

  qa('EXP-INV-009', 'A code sent to someone else does not work for another account', async (ev) => {
    const api = traced(t.call, ev);
    const g = await t.register('QA Invitee Two');
    const inv = await api('POST', '/family/invites', A1.token, { email: g.email });
    const r = await api('POST', '/invites/accept', U0.token, { code: inv.body.code });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /not valid/);
    assert.equal(await t.prisma.familyMember.count({ where: { userId: U0.id } }), 0);
  });

  qa('EXP-INV-010', 'Invite locks after 5 wrong codes, even for the right code', async (ev) => {
    const api = traced(t.call, ev);
    const g = await t.register('QA Brute');
    const inv = await api('POST', '/family/invites', A1.token, { email: g.email });
    for (let i = 0; i < 5; i++) {
      assert.equal((await api('POST', '/invites/accept', g.token, { code: `BAD${i}-ZZZ${i}`.replace(/[01]/g, '2') })).status, 400);
    }
    const r = await api('POST', '/invites/accept', g.token, { code: inv.body.code });
    assert.equal(r.status, 400, 'the right code must be refused once locked');
    const row = await t.prisma.invite.findUniqueOrThrow({ where: { id: inv.body.id } });
    ev.note(`DB: codeAttempts=${row.codeAttempts}, status=${row.status}`);
    assert.equal(row.status, 'PENDING');
  });

  qa('EXP-INV-015', 'A member cannot send, list or revoke invites', async (ev) => {
    const api = traced(t.call, ev);
    assert.equal((await api('POST', '/family/invites', M1.token, { email: 'x@example.test' })).status, 403);
    assert.equal((await api('GET', '/family/invites', M1.token)).status, 403);
    assert.equal((await api('DELETE', '/family/invites/anything', M1.token)).status, 403);
  });

  qa('EXP-ROLE-001', 'Admin-only endpoints reject a MEMBER', async (ev) => {
    const api = traced(t.call, ev);
    assert.equal((await api('PATCH', '/family', M1.token, { name: 'Hacked Family' })).status, 403);
    assert.equal((await api('PUT', '/budgets', M1.token, { month: MONTH, totalPaise: 100 })).status, 403);
    const c = await api('POST', '/categories', M1.token, { name: `QA Role ${randomBytes(2).toString('hex')}` });
    assert.equal(c.status, 201, 'members may add categories');
    assert.equal((await api('DELETE', `/categories/${c.body.id}`, M1.token)).status, 403);
    assert.equal((await api('POST', '/family/invites', M1.token, { email: 'y@example.test' })).status, 403);
    assert.equal((await api('DELETE', `/family/members/${M2.id}`, M1.token)).status, 403);
    const fam = await t.prisma.family.findFirstOrThrow({ where: { members: { some: { userId: A1.id } } } });
    assert.equal(fam.name, 'QA Family A');
  });

  qa('EXP-ROLE-003', 'A member cannot edit another member’s expense', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('PATCH', `/expenses/${m2ExpenseId}`, M1.token, { amountPaise: 999999 });
    assert.equal(r.status, 403);
    assert.equal(r.body.message, 'You can only change your own expenses');
    assert.equal((await t.prisma.expense.findUniqueOrThrow({ where: { id: m2ExpenseId } })).amountPaise, 12300);
  });
});

// ───────────────────────── Expenses: add, edit, delete ─────────────────────────
describe('ADD, EDT and DEL', () => {
  qa('EXP-ADD-001', 'Add a valid expense and verify the database row', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('POST', '/expenses', A1.token, expense({ note: 'Weekly vegetables' }));
    assert.equal(r.status, 201);
    assert.equal(r.body.amountPaise, 45050);
    const row = await t.prisma.expense.findUniqueOrThrow({ where: { id: r.body.id } });
    ev.note(`DB: amountPaise=${row.amountPaise}, paymentMethod=${row.paymentMethod}, date=${row.date.toISOString().slice(0, 10)}, userId matches=${row.userId === A1.id}`);
    assert.equal(row.amountPaise, 45050);
    assert.equal(row.userId, A1.id);
    assert.equal(row.paymentMethod, 'UPI');
    assert.equal(row.date.toISOString().slice(0, 10), D(10));
    const list = await api('GET', `/expenses?month=${MONTH}&q=Weekly vegetables`, A1.token);
    assert.ok(list.body.items.some((i: any) => i.id === r.body.id));
    ev.partial('API and database verified; the on-screen success popup is a UI check (web/mobile) not yet executed');
  });

  qa('EXP-ADD-002', 'Amount ₹0 is rejected', async (ev) => {
    const api = traced(t.call, ev);
    const n = await t.prisma.expense.count({ where: { userId: A1.id } });
    assert.equal((await api('POST', '/expenses', A1.token, expense({ amountPaise: 0 }))).status, 400);
    assert.equal(await t.prisma.expense.count({ where: { userId: A1.id } }), n);
  });

  qa('EXP-ADD-003', 'Negative amount is rejected', async (ev) => {
    const api = traced(t.call, ev);
    assert.equal((await api('POST', '/expenses', A1.token, expense({ amountPaise: -10000 }))).status, 400);
  });

  qa('EXP-ADD-018', 'Double submit: what the API does with two identical simultaneous requests', async (ev) => {
    const api = traced(t.call, ev);
    const note = `dup-${randomBytes(3).toString('hex')}`;
    const body = expense({ note, amountPaise: 55500 });
    const [a, b] = await Promise.all([api('POST', '/expenses', A1.token, body), api('POST', '/expenses', A1.token, body)]);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    const rows = await t.prisma.expense.count({ where: { note } });
    ev.note(`DB: rows created for two identical simultaneous POSTs = ${rows}`);
    ev.partial(
      `API has no duplicate protection or idempotency key: ${rows} rows were created. The Critical case expects exactly one record, which relies on the UI disabling Save; that UI behaviour is not yet executed. Defect candidate (gap G7).`,
    );
  });

  qa('EXP-ADD-031', 'Another family’s category cannot be used', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('POST', '/expenses', A1.token, expense({ categoryId: xCat }));
    assert.equal(r.status, 400);
    assert.equal(r.body.message, 'Unknown category');
  });

  qa('EXP-ADD-032', 'Extra fields cannot set another user or family (mass assignment)', async (ev) => {
    const api = traced(t.call, ev);
    const note = `mass-${randomBytes(3).toString('hex')}`;
    const xFam = await t.prisma.familyMember.findFirstOrThrow({ where: { userId: X1.id } });
    const r = await api('POST', '/expenses', A1.token, { ...expense({ note }), userId: M1.id, familyId: xFam.familyId });
    assert.equal(r.status, 201);
    const row = await t.prisma.expense.findFirstOrThrow({ where: { note } });
    const aFam = await t.prisma.familyMember.findFirstOrThrow({ where: { userId: A1.id } });
    ev.note(`DB: userId is caller=${row.userId === A1.id}, familyId is caller's=${row.familyId === aFam.familyId}`);
    assert.equal(row.userId, A1.id);
    assert.equal(row.familyId, aFam.familyId);
  });

  qa('EXP-ADD-033', 'Adding an expense without a token is rejected', async (ev) => {
    const api = traced(t.call, ev);
    assert.equal((await api('POST', '/expenses', null, expense())).status, 401);
  });

  qa('EXP-EDT-001', 'Edit amount updates the same record and the totals', async (ev) => {
    const api = traced(t.call, ev);
    const c = await api('POST', '/expenses', A1.token, expense({ amountPaise: 50000, note: 'edit-me', date: D(11) }));
    const id = c.body.id;
    const sBefore = (await api('GET', `/summary?month=${MONTH}`, A1.token)).body.expensesPaise;
    const r = await api('PATCH', `/expenses/${id}`, A1.token, { amountPaise: 75000 });
    assert.equal(r.status, 200);
    assert.equal(r.body.id, id);
    const sAfter = (await api('GET', `/summary?month=${MONTH}`, A1.token)).body.expensesPaise;
    ev.note(`month total ${sBefore} -> ${sAfter} (expected +25000)`);
    assert.equal(sAfter - sBefore, 25000);
    assert.equal((await t.prisma.expense.findUniqueOrThrow({ where: { id } })).amountPaise, 75000);
  });

  qa('EXP-EDT-008', 'Member cannot edit another member’s expense (database unchanged)', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('PATCH', `/expenses/${m2ExpenseId}`, M1.token, { note: 'hijack' });
    assert.equal(r.status, 403);
    assert.equal((await t.prisma.expense.findUniqueOrThrow({ where: { id: m2ExpenseId } })).note, 'M2 own');
  });

  qa('EXP-EDT-009', 'Another family’s expense cannot be edited (404)', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('PATCH', `/expenses/${xExpenseId}`, A1.token, { amountPaise: 1 });
    assert.equal(r.status, 404);
    assert.notEqual((await t.prisma.expense.findUniqueOrThrow({ where: { id: xExpenseId } })).amountPaise, 1);
  });

  qa('EXP-DEL-001', 'Delete an expense removes the row', async (ev) => {
    const api = traced(t.call, ev);
    const c = await api('POST', '/expenses', A1.token, expense({ note: 'delete-me' }));
    assert.equal((await api('DELETE', `/expenses/${c.body.id}`, A1.token)).status, 204);
    assert.equal(await t.prisma.expense.count({ where: { id: c.body.id } }), 0);
    ev.partial('API and database verified (hard delete); the confirmation dialog is a UI check not yet executed');
  });

  qa('EXP-DEL-003', 'Totals recalculate after a delete', async (ev) => {
    const api = traced(t.call, ev);
    const c = await api('POST', '/expenses', A1.token, expense({ amountPaise: 250000, note: 'del-totals', date: D(12), categoryId: cat['Shopping'] }));
    const s1 = (await api('GET', `/summary?month=${MONTH}`, A1.token)).body;
    await api('DELETE', `/expenses/${c.body.id}`, A1.token);
    const s2 = (await api('GET', `/summary?month=${MONTH}`, A1.token)).body;
    const shop = (s: any) => s.byCategory.find((x: any) => x.name === 'Shopping')?.spentPaise ?? 0;
    const mine = (s: any) => s.byMember.find((x: any) => x.userId === A1.id)?.spentPaise ?? 0;
    ev.note(`month ${s1.expensesPaise}->${s2.expensesPaise}; Shopping ${shop(s1)}->${shop(s2)}; admin ${mine(s1)}->${mine(s2)}`);
    assert.equal(s1.expensesPaise - s2.expensesPaise, 250000);
    assert.equal(shop(s1) - shop(s2), 250000);
    assert.equal(mine(s1) - mine(s2), 250000);
  });

  qa('EXP-DEL-005', 'Member cannot delete another member’s expense', async (ev) => {
    const api = traced(t.call, ev);
    assert.equal((await api('DELETE', `/expenses/${m2ExpenseId}`, M1.token)).status, 403);
    assert.equal(await t.prisma.expense.count({ where: { id: m2ExpenseId } }), 1);
  });

  qa('EXP-DEL-006', 'Another family’s expense cannot be deleted (404)', async (ev) => {
    const api = traced(t.call, ev);
    assert.equal((await api('DELETE', `/expenses/${xExpenseId}`, A1.token)).status, 404);
    assert.equal(await t.prisma.expense.count({ where: { id: xExpenseId } }), 1);
  });
});

// ───────────────────────── Categories, payment methods, history ─────────────────────────
describe('CAT, PAY and HIS', () => {
  qa('EXP-CAT-008', 'A custom category is private to its family', async (ev) => {
    const api = traced(t.call, ev);
    const name = `QA Pet ${randomBytes(2).toString('hex')}`;
    const c = await api('POST', '/categories', A1.token, { name });
    assert.equal(c.status, 201);
    const xList = await api('GET', '/categories', X1.token);
    assert.ok(!xList.body.some((x: any) => x.id === c.body.id), 'family X must not see it');
    const r = await api('POST', '/expenses', X1.token, expense({ categoryId: c.body.id }));
    assert.equal(r.status, 400);
  });

  let m1Card = '';
  qa('EXP-PAY-007', 'Another user’s saved card cannot be attached to an expense', async (ev) => {
    const api = traced(t.call, ev);
    const card = await api('POST', '/payment-methods', M1.token, { type: 'CARD', nickname: 'M1 HDFC Credit', cardType: 'CREDIT', lastFour: '4321' });
    assert.equal(card.status, 201);
    m1Card = card.body.id;
    const r = await api('POST', '/expenses', A1.token, expense({ paymentMethod: 'CARD', paymentMethodId: m1Card }));
    assert.equal(r.status, 400);
    assert.match(r.body.message, /not available/);
  });

  qa('EXP-PAY-008', 'Card label and id are private to the expense owner', async (ev) => {
    const api = traced(t.call, ev);
    const e = await api('POST', '/expenses', M1.token, expense({ paymentMethod: 'CARD', paymentMethodId: m1Card, note: 'm1-card-private' }));
    assert.equal(e.status, 201);
    assert.equal(e.body.paymentMethodLabel, 'M1 HDFC Credit ••4321', 'the owner sees the label');
    for (const viewer of [A1, M2]) {
      const list = await api('GET', `/expenses?q=m1-card-private`, viewer.token);
      const row = list.body.items[0];
      assert.equal(row.paymentMethodId, null);
      assert.equal(row.paymentMethodLabel, null);
      const s = JSON.stringify(list.body);
      assert.ok(!s.includes('4321') && !s.includes('M1 HDFC'), 'no nickname or last 4 for others');
    }
  });

  qa('EXP-PAY-012', 'A full card number, CVV or PIN is rejected and never stored', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('POST', '/payment-methods', M1.token, { type: 'CARD', nickname: 'Bad Card', cardType: 'CREDIT', lastFour: '1111', cardNumber: '4111111111111111', cvv: '123', pin: '4321' });
    assert.equal(r.status, 400);
    assert.equal(await t.prisma.savedPaymentMethod.count({ where: { nickname: 'Bad Card' } }), 0);
  });

  let bankId = '';
  qa('EXP-PAY-018', 'Revealing a bank account number needs the correct password', async (ev) => {
    const api = traced(t.call, ev);
    const b = await api('POST', '/payment-methods', M1.token, { type: 'BANK', nickname: 'M1 SBI', accountNumber: '123456789012', confirmAccountNumber: '123456789012' });
    assert.equal(b.status, 201);
    bankId = b.body.id;
    const raw = await t.prisma.savedPaymentMethod.findUniqueOrThrow({ where: { id: bankId } });
    ev.note(`DB: accountNumberEnc prefix=${raw.accountNumberEnc?.slice(0, 3)}, contains plain digits: ${raw.accountNumberEnc?.includes('123456789012')}`);
    assert.ok(!raw.accountNumberEnc!.includes('123456789012'));
    const bad = await api('POST', `/payment-methods/${bankId}/reveal`, M1.token, { password: 'wrong-password' });
    assert.ok([400, 401, 403].includes(bad.status));
    assert.ok(!JSON.stringify(bad.body).includes('123456789012'));
    const good = await api('POST', `/payment-methods/${bankId}/reveal`, M1.token, { password: M1.password });
    assert.equal(good.status, 200);
    assert.equal(good.body.accountNumber, '123456789012');
  });

  qa('EXP-PAY-022', 'Nobody else (not even the admin) can touch another user’s saved method', async (ev) => {
    const api = traced(t.call, ev);
    assert.equal((await api('GET', '/payment-methods', A1.token)).body.items.some((i: any) => i.id === bankId || i.id === m1Card), false);
    assert.equal((await api('PATCH', `/payment-methods/${bankId}`, A1.token, { nickname: 'Stolen' })).status, 404);
    assert.equal((await api('DELETE', `/payment-methods/${bankId}`, A1.token)).status, 404);
    assert.equal((await api('POST', `/payment-methods/${bankId}/reveal`, A1.token, { password: A1.password })).status, 404);
    assert.equal((await t.prisma.savedPaymentMethod.findUniqueOrThrow({ where: { id: bankId } })).nickname, 'M1 SBI');
  });

  qa('EXP-HIS-021', 'Two families never see each other’s expenses', async (ev) => {
    const api = traced(t.call, ev);
    const a = await api('GET', '/expenses?limit=200', A1.token);
    const x = await api('GET', '/expenses?limit=200', X1.token);
    assert.ok(!a.body.items.some((i: any) => i.id === xExpenseId));
    assert.ok(!x.body.items.some((i: any) => i.userId === A1.id));
    for (const q of [`userId=${X1.id}`, `categoryId=${xCat}`]) {
      const r = await api('GET', `/expenses?${q}`, A1.token);
      assert.equal(r.status, 200);
      assert.equal(r.body.totalCount, 0, `${q} must return nothing for family A`);
    }
  });
});

// ───────────────────────── Budget and money correctness ─────────────────────────
describe('BUD, DSH and SUM', () => {
  qa('EXP-BUD-001', 'Admin sets the total monthly budget', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('PUT', '/budgets', A1.token, { month: '2026-07', totalPaise: 5000000, categories: [] });
    assert.equal(r.status, 200);
    assert.equal(r.body.totalPaise, 5000000);
    assert.equal((await api('GET', '/budgets?month=2026-07', M1.token)).body.totalPaise, 5000000);
  });

  qa('EXP-BUD-002', 'Reference case: ₹50,000 budget, ₹12,500 + ₹5,000 + ₹2,500 spent', async (ev) => {
    const api = traced(t.call, ev);
    const b = await t.register('QA Budget Owner');
    await t.createFamily(b, 'QA Budget Family');
    await api('PUT', '/budgets', b.token, { month: MONTH, totalPaise: 5000000, categories: [] });
    for (const amt of [1250000, 500000, 250000]) {
      assert.equal((await api('POST', '/expenses', b.token, expense({ amountPaise: amt, note: 'ref' }))).status, 201);
    }
    const s = (await api('GET', `/summary?month=${MONTH}`, b.token)).body;
    ev.note(`summary: expensesPaise=${s.expensesPaise} totalBudgetPaise=${s.totalBudgetPaise} remainingBudgetPaise=${s.remainingBudgetPaise}`);
    assert.equal(s.expensesPaise, 2000000, 'total expense ₹20,000');
    assert.equal(s.remainingBudgetPaise, 3000000, 'remaining budget ₹30,000');
    const bv = (await api('GET', `/budgets?month=${MONTH}`, b.token)).body;
    assert.equal(bv.totalPaise, 5000000);
  });

  qa('EXP-BUD-009', 'A member cannot change budgets but can read them', async (ev) => {
    const api = traced(t.call, ev);
    assert.equal((await api('PUT', '/budgets', M1.token, { month: '2026-07', totalPaise: 1, categories: [] })).status, 403);
    assert.equal((await api('GET', '/budgets?month=2026-07', M1.token)).body.totalPaise, 5000000);
  });

  qa('EXP-DSH-002', 'Dashboard total equals the list total and the database sum (15 known expenses)', async (ev) => {
    const api = traced(t.call, ev);
    const d = await t.register('QA Dash Owner');
    await t.createFamily(d, 'QA Dash Family');
    const amounts = [1, 99, 100, 101, 1999, 2500, 12345, 45050, 99999, 100000, 123456, 250000, 500001, 1250000, 3333333];
    for (const [i, amt] of amounts.entries()) {
      assert.equal((await api('POST', '/expenses', d.token, expense({ amountPaise: amt, date: D(1 + i), note: 'dash' }))).status, 201);
    }
    const expected = amounts.reduce((a, b) => a + b, 0);
    const sum = (await api('GET', `/summary?month=${MONTH}`, d.token)).body;
    const list = (await api('GET', `/expenses?month=${MONTH}&limit=200`, d.token)).body;
    const fam = await t.prisma.familyMember.findFirstOrThrow({ where: { userId: d.id } });
    const db = await t.prisma.expense.aggregate({ where: { familyId: fam.familyId, date: { gte: new Date('2026-03-01'), lt: new Date('2026-04-01') } }, _sum: { amountPaise: true } });
    ev.note(`expected=${expected} summary=${sum.expensesPaise} list=${list.totalPaise} db=${db._sum.amountPaise}`);
    assert.equal(sum.expensesPaise, expected);
    assert.equal(list.totalPaise, expected);
    assert.equal(db._sum.amountPaise, expected);
    assert.equal(list.items.length, 15);
  });

  qa('EXP-SUM-001', 'Category totals add up to the month total', async (ev) => {
    const api = traced(t.call, ev);
    const d = await t.register('QA Cat Totals');
    await t.createFamily(d, 'QA Cat Family');
    const plan: [string, number][] = [['Groceries', 40000], ['Groceries', 15050], ['Rent & Housing', 1500000], ['Food & Dining', 25500]];
    for (const [name, amt] of plan) await api('POST', '/expenses', d.token, expense({ amountPaise: amt, categoryId: cat[name] }));
    const s = (await api('GET', `/summary?month=${MONTH}`, d.token)).body;
    const by = Object.fromEntries(s.byCategory.map((c: any) => [c.name, c.spentPaise]));
    ev.note(`byCategory=${short(by)}`);
    assert.equal(by['Groceries'], 55050);
    assert.equal(by['Rent & Housing'], 1500000);
    assert.equal(by['Food & Dining'], 25500);
    assert.equal(s.byCategory.reduce((a: number, c: any) => a + c.spentPaise, 0), s.expensesPaise);
    assert.deepEqual(s.byCategory.map((c: any) => c.spentPaise), [...s.byCategory.map((c: any) => c.spentPaise)].sort((a, b) => b - a), 'sorted by spend');
  });

  qa('EXP-SUM-003', 'A deleted expense is no longer counted anywhere', async (ev) => {
    const api = traced(t.call, ev);
    const d = await t.register('QA Deleted Totals');
    await t.createFamily(d, 'QA Del Family');
    const keep = await api('POST', '/expenses', d.token, expense({ amountPaise: 10000 }));
    const gone = await api('POST', '/expenses', d.token, expense({ amountPaise: 20000 }));
    assert.equal((await api('GET', `/summary?month=${MONTH}`, d.token)).body.expensesPaise, 30000);
    await api('DELETE', `/expenses/${gone.body.id}`, d.token);
    const s = (await api('GET', `/summary?month=${MONTH}`, d.token)).body;
    const l = (await api('GET', `/expenses?month=${MONTH}`, d.token)).body;
    assert.equal(s.expensesPaise, 10000);
    assert.equal(l.totalPaise, 10000);
    assert.equal(s.byMember[0].spentPaise, 10000);
    assert.equal(s.byCategory[0].spentPaise, 10000);
    assert.equal(s.recent.length, 1);
    assert.equal(s.recent[0].id, keep.body.id);
  });
});

// ───────────────────────── Database integrity ─────────────────────────
describe('DB', () => {
  qa('EXP-DB-001', 'UI-equivalent save matches the database exactly (₹1,234.56)', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('POST', '/expenses', A1.token, expense({ amountPaise: 123456, note: 'db-001', paymentMethod: 'BANK_TRANSFER' }));
    const row = await t.prisma.expense.findUniqueOrThrow({ where: { id: r.body.id } });
    const fam = await t.prisma.familyMember.findFirstOrThrow({ where: { userId: A1.id } });
    ev.note(`row: amountPaise=${row.amountPaise} mode=${row.paymentMethod} date=${row.date.toISOString().slice(0, 10)} familyOk=${row.familyId === fam.familyId} userOk=${row.userId === A1.id}`);
    assert.equal(row.amountPaise, 123456);
    assert.equal(row.paymentMethod, 'BANK_TRANSFER');
    assert.equal(row.familyId, fam.familyId);
    assert.equal(row.userId, A1.id);
    assert.equal(row.categoryId, cat['Groceries']);
  });

  qa('EXP-DB-002', 'Editing one expense changes only that row', async (ev) => {
    const api = traced(t.call, ev);
    const a = await api('POST', '/expenses', A1.token, expense({ note: 'twin', amountPaise: 11100 }));
    const b = await api('POST', '/expenses', A1.token, expense({ note: 'twin', amountPaise: 11100 }));
    const bBefore = await t.prisma.expense.findUniqueOrThrow({ where: { id: b.body.id } });
    const aBefore = await t.prisma.expense.findUniqueOrThrow({ where: { id: a.body.id } });
    await new Promise((r) => setTimeout(r, 20));
    await api('PATCH', `/expenses/${a.body.id}`, A1.token, { amountPaise: 22200 });
    const aAfter = await t.prisma.expense.findUniqueOrThrow({ where: { id: a.body.id } });
    const bAfter = await t.prisma.expense.findUniqueOrThrow({ where: { id: b.body.id } });
    assert.equal(aAfter.amountPaise, 22200);
    assert.ok(aAfter.updatedAt > aBefore.updatedAt, 'updatedAt moved forward');
    assert.equal(bAfter.amountPaise, 11100);
    assert.equal(bAfter.updatedAt.getTime(), bBefore.updatedAt.getTime());
  });

  qa('EXP-DB-004', 'Dashboard equals the database: total, category and member', async (ev) => {
    const api = traced(t.call, ev);
    const s = (await api('GET', `/summary?month=${MONTH}`, A1.token)).body;
    const fam = await t.prisma.familyMember.findFirstOrThrow({ where: { userId: A1.id } });
    const range = { gte: new Date('2026-03-01'), lt: new Date('2026-04-01') };
    const total = await t.prisma.expense.aggregate({ where: { familyId: fam.familyId, date: range }, _sum: { amountPaise: true } });
    const byCat = await t.prisma.expense.groupBy({ by: ['categoryId'], where: { familyId: fam.familyId, date: range }, _sum: { amountPaise: true } });
    const byUser = await t.prisma.expense.groupBy({ by: ['userId'], where: { familyId: fam.familyId, date: range }, _sum: { amountPaise: true } });
    assert.equal(s.expensesPaise, total._sum.amountPaise);
    for (const c of byCat) assert.equal(s.byCategory.find((x: any) => x.categoryId === c.categoryId).spentPaise, c._sum.amountPaise);
    for (const u of byUser) assert.equal(s.byMember.find((x: any) => x.userId === u.userId).spentPaise, u._sum.amountPaise);
    ev.note(`family A March total ${s.expensesPaise} matches DB across ${byCat.length} categories and ${byUser.length} members`);
  });
});

// ───────────────────────── Security ─────────────────────────
describe('SEC', () => {
  qa('EXP-SEC-001', 'Reading another family’s expense by id returns 404', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('GET', `/expenses/${xExpenseId}`, A1.token);
    assert.equal(r.status, 404);
    assert.ok(!JSON.stringify(r.body).includes('X private'));
  });

  qa('EXP-SEC-002', 'List endpoints return only the caller’s family data', async (ev) => {
    const api = traced(t.call, ev);
    for (const p of ['/expenses', '/income?month=2026-03', '/budgets?month=2026-03', '/summary?month=2026-03', '/categories', '/family']) {
      const s = JSON.stringify((await api('GET', p, A1.token)).body);
      assert.ok(!s.includes(X1.id) && !s.includes(xExpenseId) && !s.includes('QA Family X') && !s.includes('QA X Only') && !s.includes('X private'), `${p} leaks family X data`);
    }
  });

  qa('EXP-SEC-003', 'Another family’s income cannot be changed or deleted', async (ev) => {
    const api = traced(t.call, ev);
    assert.equal((await api('PATCH', `/income/${xIncomeId}`, A1.token, { amountPaise: 1 })).status, 404);
    assert.equal((await api('DELETE', `/income/${xIncomeId}`, A1.token)).status, 404);
    assert.equal((await t.prisma.income.findUniqueOrThrow({ where: { id: xIncomeId } })).amountPaise, 5000000);
  });

  qa('EXP-SEC-004', 'Every protected route returns 401 without a token', async (ev) => {
    const api = traced(t.call, ev);
    const routes: [string, string][] = [
      ['GET', '/me'], ['PATCH', '/me'], ['POST', '/family'], ['GET', '/family'], ['PATCH', '/family'],
      ['POST', '/family/invites'], ['GET', '/family/invites'], ['DELETE', '/family/members/x'], ['POST', '/invites/accept'],
      ['GET', '/categories'], ['POST', '/categories'], ['GET', '/expenses'], ['POST', '/expenses'], ['GET', '/expenses/x'],
      ['PATCH', '/expenses/x'], ['DELETE', '/expenses/x'], ['GET', '/income'], ['POST', '/income'], ['GET', '/budgets'],
      ['PUT', '/budgets'], ['GET', '/summary'], ['GET', '/payment-methods'], ['POST', '/payment-methods'],
    ];
    const bad: string[] = [];
    for (const [m, p] of routes) {
      const r = await t.call(m, p, null, m === 'GET' || m === 'DELETE' ? undefined : {});
      if (r.status !== 401) bad.push(`${m} ${p} -> ${r.status}`);
    }
    ev.note(`${routes.length} routes checked without a token; not 401: ${bad.length ? bad.join(', ') : 'none'}`);
    assert.deepEqual(bad, []);
  });

  qa('EXP-SEC-005', 'The admin and other members never see another user’s card data', async (ev) => {
    const api = traced(t.call, ev);
    for (const viewer of [A1, M2]) {
      for (const p of ['/expenses?limit=200', `/summary?month=${MONTH}`, '/family']) {
        const s = JSON.stringify((await api('GET', p, viewer.token)).body);
        for (const secret of ['4321', 'M1 HDFC', m1Card, 'M1 SBI', bankId, '123456789012']) {
          assert.ok(!s.includes(secret), `${p} leaked "${secret}" to a different user`);
        }
      }
    }
  });

  qa('EXP-SEC-007', 'SQL injection text is treated as data', async (ev) => {
    const api = traced(t.call, ev);
    const payload = `' OR 1=1 --`;
    const r = await api('GET', `/expenses?q=${encodeURIComponent(payload)}`, A1.token);
    assert.equal(r.status, 200);
    assert.equal(r.body.totalCount, 0, 'must not return every row');
    const w = await api('POST', '/expenses', A1.token, expense({ note: `Robert'); DROP TABLE "Expense";--` }));
    assert.equal(w.status, 201);
    assert.ok((await t.prisma.expense.count()) > 0, 'table still exists');
    const row = await t.prisma.expense.findUniqueOrThrow({ where: { id: w.body.id } });
    assert.equal(row.note, `Robert'); DROP TABLE "Expense";--`);
  });

  qa('EXP-SEC-008', 'Script text in notes and categories is stored and returned as plain text', async (ev) => {
    const api = traced(t.call, ev);
    const xss = '<img src=x onerror=alert(1)>';
    const w = await api('POST', '/expenses', A1.token, expense({ note: xss }));
    assert.equal(w.status, 201);
    assert.equal((await api('GET', `/expenses/${w.body.id}`, A1.token)).body.note, xss);
    ev.partial('API returns the text unchanged; whether the web/mobile screens render it as text is a UI check not yet executed (Playwright)');
  });
});
