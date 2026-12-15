import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/csv';
import { startApp, type Ctx, type TestUser } from './helpers';

describe('csv parser', () => {
  it('reads plain rows, CRLF, blank trailing line and a BOM', () => {
    assert.deepEqual(parseCsv('﻿a,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']]);
  });
  it('handles quoted commas, doubled quotes and newlines inside quotes', () => {
    assert.deepEqual(parseCsv('code,name\n6100,"Travel, local"\n6200,"He said ""hi"""\n6300,"two\nlines"'), [
      ['code', 'name'],
      ['6100', 'Travel, local'],
      ['6200', 'He said "hi"'],
      ['6300', 'two\nlines'],
    ]);
  });
  it('keeps empty cells and rejects an unclosed quote', () => {
    assert.deepEqual(parseCsv('a,,c'), [['a', '', 'c']]);
    assert.throws(() => parseCsv('a,"b'), /closing quote/);
  });
});

describe('chart of accounts', () => {
  let t: Ctx;
  let fin: TestUser, mgr: TestUser, emp: TestUser, other: TestUser;
  before(async () => {
    t = await startApp();
    [fin, mgr, emp, other] = await Promise.all(['Fin', 'Mgr', 'Emp', 'Other'].map((n) => t.register(n)));
    await t.createOrg(fin, 'Acme Pvt Ltd');
    await t.addMember(fin, mgr, 'MANAGER');
    await t.addMember(fin, emp, 'EMPLOYEE', mgr.memberId);
    await t.createOrg(other, 'Other Corp');
  });
  after(async () => t.close());

  const add = async (u: TestUser, body: Record<string, unknown>) => t.call('POST', '/corp/accounts', u.token, body);

  describe('roles', () => {
    it('everyone can read; only finance can create, change, delete or import', async () => {
      for (const u of [fin, mgr, emp]) assert.equal((await t.call('GET', '/corp/accounts', u.token)).status, 200);
      for (const u of [mgr, emp]) {
        assert.equal((await add(u, { code: 'X1', name: 'Nope' })).status, 403);
        assert.equal((await t.call('PATCH', '/corp/accounts/whatever', u.token, { name: 'No' })).status, 403);
        assert.equal((await t.call('DELETE', '/corp/accounts/whatever', u.token)).status, 403);
        assert.equal((await t.call('POST', '/corp/accounts/import', u.token, { csv: 'code,name\nA,Aa' })).status, 403);
      }
      assert.equal((await t.call('GET', '/corp/accounts')).status, 401);
    });
  });

  describe('create and validate', () => {
    it('creates an account; codes are normalised to upper case and unique per organisation', async () => {
      const r = await add(fin, { code: '6120', name: 'Local travel', description: 'Taxi, auto, metro for work trips' });
      assert.equal(r.status, 201);
      assert.equal((await add(fin, { code: '6120', name: 'Duplicate' })).status, 409);
      const lower = await add(fin, { code: 'tel-1', name: 'Telephone' });
      assert.equal(lower.body.code, 'TEL-1');
      assert.equal((await add(fin, { code: 'TEL-1', name: 'Again' })).status, 409);
      // the same code in another organisation is fine
      assert.equal((await add(other, { code: '6120', name: 'Their travel' })).status, 201);
    });
    it('rejects bad input', async () => {
      for (const body of [
        { code: '', name: 'Aa' },
        { code: 'has space', name: 'Aa' },
        { code: 'A'.repeat(21), name: 'Aa' },
        { code: 'OK1', name: 'x' },
        { code: 'OK2', name: 'Fine', description: 'd'.repeat(301) },
        { code: 'OK3', name: 'Fine', organizationId: other.orgId },
        { code: 'OK4', name: 'Fine', active: false },
      ]) {
        assert.equal((await add(fin, body)).status, 400, JSON.stringify(body).slice(0, 60));
      }
    });
  });

  describe('hierarchy', () => {
    it('supports parents, rejects parents from another organisation, loops and self-parenting', async () => {
      const parent = (await add(fin, { code: 'P1', name: 'Travel' })).body;
      const child = (await add(fin, { code: 'C1', name: 'Local', parentId: parent.id })).body;
      assert.equal(child.parentId, parent.id);
      const theirs = (await add(other, { code: 'P9', name: 'Theirs' })).body;
      assert.equal((await add(fin, { code: 'C2', name: 'Bad parent', parentId: theirs.id })).status, 400);
      assert.equal((await t.call('PATCH', `/corp/accounts/${parent.id}`, fin.token, { parentId: child.id })).status, 400, 'loop');
      assert.equal((await t.call('PATCH', `/corp/accounts/${parent.id}`, fin.token, { parentId: parent.id })).status, 400, 'self');
      const grand = (await add(fin, { code: 'G1', name: 'Grand', parentId: child.id })).body;
      assert.equal((await t.call('PATCH', `/corp/accounts/${parent.id}`, fin.token, { parentId: grand.id })).status, 400, 'deep loop');
    });
  });

  describe('using accounts on expenses', () => {
    let acct: any, expense: any;
    const exp = (over: Record<string, unknown> = {}) => ({
      merchant: 'Taxi Co',
      expenseDate: new Date(Date.now() - 86400000).toISOString().slice(0, 10),
      amountMinor: 45000,
      paymentMethod: 'UPI',
      businessPurpose: 'Client meeting',
      ...over,
    });
    before(async () => {
      acct = (await add(fin, { code: 'EXP-1', name: 'Meals' })).body;
    });

    it('an expense can be coded to an account, and the response says which', async () => {
      const r = await t.call('POST', '/corp/expenses', emp.token, exp({ glAccountId: acct.id }));
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.glAccount.code, 'EXP-1');
      expense = r.body;
    });
    it('an unknown account, or another organisation\'s account, is refused', async () => {
      const theirs = (await add(other, { code: 'T-1', name: 'Theirs' })).body;
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ glAccountId: theirs.id }))).status, 400);
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ glAccountId: 'nope' }))).status, 400);
    });
    it('changing the account of a submitted expense is a key-field change and is audited', async () => {
      const other2 = (await add(fin, { code: 'EXP-2', name: 'Travel' })).body;
      const sub = (await t.call('POST', '/corp/expenses', emp.token, exp({ glAccountId: acct.id, submit: true }))).body;
      const r = await t.call('PATCH', `/corp/expenses/${sub.id}`, emp.token, { glAccountId: other2.id });
      assert.equal(r.status, 200);
      assert.equal(r.body.glAccount.code, 'EXP-2');
      const d = await t.call('GET', `/corp/expenses/${sub.id}`, emp.token);
      assert.equal(d.body.timeline.find((x: any) => x.action === 'expense.updated').after.approvalReset, true);
    });
    it('a used account cannot be deleted or have its code changed, but can be deactivated', async () => {
      assert.equal((await t.call('DELETE', `/corp/accounts/${acct.id}`, fin.token)).status, 409);
      assert.equal((await t.call('PATCH', `/corp/accounts/${acct.id}`, fin.token, { code: 'EXP-9' })).status, 409);
      assert.equal((await t.call('PATCH', `/corp/accounts/${acct.id}`, fin.token, { name: 'Meals & refreshments' })).status, 200);
      const off = await t.call('PATCH', `/corp/accounts/${acct.id}`, fin.token, { active: false });
      assert.equal(off.body.active, false);
      assert.equal(off.body.expenseCount >= 1, true);
    });
    it('an inactive account cannot be newly chosen, but old expenses keep it and stay editable', async () => {
      assert.equal((await t.call('POST', '/corp/expenses', emp.token, exp({ glAccountId: acct.id }))).status, 400);
      const edited = await t.call('PATCH', `/corp/expenses/${expense.id}`, emp.token, { businessPurpose: 'Client meeting, Pune' });
      assert.equal(edited.status, 200);
      assert.equal(edited.body.glAccount.code, 'EXP-1');
      const active = (await t.call('GET', '/corp/accounts?active=true', emp.token)).body;
      assert.ok(!active.some((a: any) => a.id === acct.id));
      const all = (await t.call('GET', '/corp/accounts', emp.token)).body;
      assert.ok(all.some((a: any) => a.id === acct.id));
    });
    it('an unused account can be deleted, and the deletion is audited', async () => {
      const a = (await add(fin, { code: 'TMP-1', name: 'Temporary' })).body;
      assert.equal((await t.call('DELETE', `/corp/accounts/${a.id}`, fin.token)).status, 204);
      const rows = await t.prisma.auditLog.findMany({ where: { entityId: a.id } });
      assert.deepEqual(rows.map((r: any) => r.action).sort(), ['account.created', 'account.deleted']);
    });
    it('another organisation cannot see or change my accounts', async () => {
      const mine = (await add(fin, { code: 'ISO-1', name: 'Isolated' })).body;
      assert.ok(!(await t.call('GET', '/corp/accounts', other.token)).body.some((a: any) => a.id === mine.id));
      assert.equal((await t.call('PATCH', `/corp/accounts/${mine.id}`, other.token, { name: 'Hacked' })).status, 404);
      assert.equal((await t.call('DELETE', `/corp/accounts/${mine.id}`, other.token)).status, 404);
    });
  });

  describe('csv import', () => {
    const imp = (u: TestUser, csv: string) => t.call('POST', '/corp/accounts/import', u.token, { csv });
    it('imports accounts with descriptions and parents (in any order), quoting included', async () => {
      const csv = [
        'code,name,description,parentCode',
        'IMP-2,"Local, taxi","Taxi, auto and metro",IMP-1',
        'IMP-1,Travel,All travel costs,',
        'IMP-3,Meals,,',
      ].join('\n');
      const r = await imp(fin, csv);
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.created, 3);
      const list = (await t.call('GET', '/corp/accounts', fin.token)).body;
      const child = list.find((a: any) => a.code === 'IMP-2');
      const parent = list.find((a: any) => a.code === 'IMP-1');
      assert.equal(child.parentId, parent.id);
      assert.equal(child.name, 'Local, taxi');
      assert.equal(child.description, 'Taxi, auto and metro');
    });
    it('imports multiple write batches with parent links in one transaction', async () => {
      const records = Array.from({ length: 105 }, (_, i) => `BATCH${i},Batch account ${i},,${i === 104 ? '' : 'BATCH104'}`);
      const result = await t.call('POST', '/corp/accounts/import', fin.token, {
        csv: ['code,name,description,parentCode', ...records].join('\n'),
      });
      assert.equal(result.status, 201, JSON.stringify(result.body));
      assert.equal(result.body.created, 105);
      const rows = (await t.call('GET', '/corp/accounts', fin.token)).body;
      const parent = rows.find((row: { code: string }) => row.code === 'BATCH104');
      assert.equal(rows.filter((row: { parentId: string }) => row.parentId === parent.id).length, 104);
    });

    it('can point at an account that already exists', async () => {
      const r = await imp(fin, 'code,name,parentCode\nIMP-4,Hotels,IMP-1');
      assert.equal(r.status, 201);
    });
    it('is all-or-nothing and lists every problem with its line number', async () => {
      const before = (await t.call('GET', '/corp/accounts', fin.token)).body.length;
      const csv = [
        'code,name,parentCode',
        'OK-1,Fine,',
        'IMP-1,Already there,',
        'bad code!,Bad,',
        'OK-2,x,',
        'OK-3,Orphan,NOPE',
        'OK-1,Duplicate in file,',
      ].join('\n');
      const r = await imp(fin, csv);
      assert.equal(r.status, 400);
      const lines = r.body.problems.map((p: any) => p.line);
      assert.deepEqual(lines, [3, 4, 5, 6, 7]);
      assert.equal((await t.call('GET', '/corp/accounts', fin.token)).body.length, before, 'nothing saved');
    });
    it('detects loops inside the file', async () => {
      const r = await imp(fin, 'code,name,parentCode\nLP-1,One,LP-2\nLP-2,Two,LP-1');
      assert.equal(r.status, 400);
      assert.match(JSON.stringify(r.body.problems), /loop/);
    });
    it('rejects a missing header, no rows, or too many rows, and a huge request', async () => {
      assert.equal((await imp(fin, 'foo,bar\n1,2')).status, 400);
      assert.equal((await imp(fin, 'code,name')).status, 400);
      const many = ['code,name', ...Array.from({ length: 501 }, (_, i) => `R${i},Row ${i}`)].join('\n');
      assert.equal((await imp(fin, many)).status, 400);
      const big = await t.call('POST', '/corp/accounts/import', fin.token, { csv: 'x'.repeat(200_000) });
      assert.ok([400, 413].includes(big.status));
    });
    it('imports into the caller\'s organisation only', async () => {
      await imp(fin, 'code,name\nONLY-FIN,Finance only');
      assert.ok(!(await t.call('GET', '/corp/accounts', other.token)).body.some((a: any) => a.code === 'ONLY-FIN'));
    });
  });
});
