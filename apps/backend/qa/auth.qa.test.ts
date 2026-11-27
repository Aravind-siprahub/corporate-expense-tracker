// Critical test cases: authentication, password reset and profile (own file = own process = own rate-limit window).
import { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { qa, startApp, traced, type Ctx, type TestUser } from './qaHelpers';
import { hashCode } from '../src/codes';

let t: Ctx;
let A1: TestUser;

before(async () => {
  t = await startApp();
  A1 = await t.register('QA Admin');
  await t.createFamily(A1, 'QA Auth Family');
});

after(async () => {
  await t.close();
});

// ───────────────────────── Authentication ─────────────────────────
describe('AUTH', () => {
  qa('EXP-AUTH-001', 'Register with valid details', async (ev) => {
    const api = traced(t.call, ev);
    const email = `qa-auth1-${randomBytes(3).toString('hex')}@example.test`;
    const r = await api('POST', '/auth/register', null, { name: 'Priya Sharma', email, password: 'Pass@1234' });
    assert.equal(r.status, 201);
    assert.ok(r.body.token && r.body.user.id);
    assert.equal(r.body.family, null);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email } });
    ev.note(`DB: user row found, passwordHash prefix=${row.passwordHash.slice(0, 4)} (bcrypt), equals plain password: ${row.passwordHash === 'Pass@1234'}`);
    assert.match(row.passwordHash, /^\$2[aby]\$/);
    assert.notEqual(row.passwordHash, 'Pass@1234');
    await t.prisma.user.delete({ where: { id: row.id } });
  });

  qa('EXP-AUTH-002', 'Duplicate email is rejected', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('POST', '/auth/register', null, { name: 'Dup', email: A1.email, password: 'Pass@1234' });
    assert.equal(r.status, 409);
    assert.match(r.body.message, /already exists/);
    const n = await t.prisma.user.count({ where: { email: A1.email } });
    ev.note(`DB: rows with that email = ${n}`);
    assert.equal(n, 1);
  });

  qa('EXP-AUTH-011', 'Script / SQL text in the name is stored as plain text', async (ev) => {
    const api = traced(t.call, ev);
    const xss = `<script>alert(1)</script>`;
    const email = `qa-xss-${randomBytes(3).toString('hex')}@example.test`;
    const r = await api('POST', '/auth/register', null, { name: xss, email, password: 'Pass@1234' });
    assert.equal(r.status, 201);
    const me = await api('GET', '/me', r.body.token);
    assert.equal(me.body.user.name, xss, 'returned verbatim, not executed or altered');
    ev.note('API side only: output encoding in the web/mobile UI and email templates is covered separately (Playwright / manual).');
    ev.partial('API stores and returns the text verbatim; rendering in web, mobile and email not yet executed');
    await t.prisma.user.delete({ where: { email } });
  });

  qa('EXP-AUTH-015', 'Valid login', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('POST', '/auth/login', null, { email: A1.email, password: A1.password });
    assert.equal(r.status, 200);
    assert.ok(r.body.token);
    assert.equal(r.body.family.role, 'ADMIN');
  });

  qa('EXP-AUTH-016', 'Wrong password gives 401 with a generic message', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('POST', '/auth/login', null, { email: A1.email, password: 'Wrong@123' });
    assert.equal(r.status, 401);
    assert.equal(r.body.message, 'Invalid email or password');
  });

  qa('EXP-AUTH-020', 'Responses never contain the password hash', async (ev) => {
    const api = traced(t.call, ev);
    const l = await api('POST', '/auth/login', null, { email: A1.email, password: A1.password });
    const me = await api('GET', '/me', A1.token);
    for (const body of [l.body, me.body]) {
      const s = JSON.stringify(body);
      assert.ok(!/passwordHash/i.test(s) && !s.includes('$2'), 'no hash in response');
    }
  });

  qa('EXP-AUTH-025', 'A tampered token is rejected', async (ev) => {
    const api = traced(t.call, ev);
    const bad = A1.token.slice(0, -2) + (A1.token.endsWith('AA') ? 'BB' : 'AA');
    const r = await api('GET', '/me', bad);
    assert.equal(r.status, 401);
    assert.equal(r.body.code, 'SESSION_EXPIRED');
  });
});

// ───────────────────────── Password reset / profile ─────────────────────────
describe('PWD and PRO', () => {
  const KNOWN = 'QA7K3M9P';
  const seedReset = async (userId: string) => {
    await t.prisma.passwordReset.deleteMany({ where: { userId } });
    return t.prisma.passwordReset.create({
      data: { userId, codeHash: hashCode(KNOWN), expiresAt: new Date(Date.now() + 30 * 60 * 1000) },
    });
  };

  qa('EXP-PWD-001', 'Forgot password stores a hashed, expiring code', async (ev) => {
    const api = traced(t.call, ev);
    const r = await api('POST', '/auth/forgot', null, { email: A1.email });
    assert.equal(r.status, 204);
    const row = await t.prisma.passwordReset.findFirstOrThrow({ where: { userId: A1.id } });
    const mins = Math.round((row.expiresAt.getTime() - Date.now()) / 60000);
    ev.note(`DB: codeHash length=${row.codeHash.length}, expires in ~${mins} min`);
    assert.equal(row.codeHash.length, 64);
    assert.ok(mins >= 29 && mins <= 30);
    ev.partial('Email delivery not executed (no mail provider in the test environment); API and database parts verified');
  });

  qa('EXP-PWD-003', 'Reset with a valid code changes the password', async (ev) => {
    const api = traced(t.call, ev);
    const u = await t.register('QA Reset');
    await seedReset(u.id);
    const r = await api('POST', '/auth/reset', null, { email: u.email, code: 'qa7k-3m9p', newPassword: 'NewPass@123' });
    assert.equal(r.status, 204);
    assert.equal((await api('POST', '/auth/login', null, { email: u.email, password: 'NewPass@123' })).status, 200);
    assert.equal((await api('POST', '/auth/login', null, { email: u.email, password: u.password })).status, 401);
  });

  qa('EXP-PWD-006', 'Code locks after 5 wrong tries', async (ev) => {
    const api = traced(t.call, ev);
    const u = await t.register('QA Lock');
    await seedReset(u.id);
    for (let i = 0; i < 5; i++) {
      assert.equal((await api('POST', '/auth/reset', null, { email: u.email, code: `ZZZZ-ZZ${i}9`, newPassword: 'NewPass@123' })).status, 400);
    }
    const right = await api('POST', '/auth/reset', null, { email: u.email, code: KNOWN, newPassword: 'NewPass@123' });
    assert.equal(right.status, 400, 'correct code must be refused after 5 wrong tries');
    const row = await t.prisma.passwordReset.findFirstOrThrow({ where: { userId: u.id } });
    ev.note(`DB: attempts=${row.attempts}, usedAt=${row.usedAt}`);
    assert.equal(row.usedAt, null);
  });

  qa('EXP-PWD-008', 'A reset code works only once', async (ev) => {
    const api = traced(t.call, ev);
    const u = await t.register('QA Once');
    await seedReset(u.id);
    assert.equal((await api('POST', '/auth/reset', null, { email: u.email, code: KNOWN, newPassword: 'FirstNew@123' })).status, 204);
    assert.equal((await api('POST', '/auth/reset', null, { email: u.email, code: KNOWN, newPassword: 'SecondNew@123' })).status, 400);
    assert.equal((await api('POST', '/auth/login', null, { email: u.email, password: 'FirstNew@123' })).status, 200);
  });

  qa('EXP-PRO-005', 'Change password with the correct current password', async (ev) => {
    const api = traced(t.call, ev);
    const u = await t.register('QA Pw Change');
    const r = await api('PATCH', '/me', u.token, { currentPassword: u.password, newPassword: 'Changed@1234' });
    assert.equal(r.status, 200);
    assert.equal((await api('POST', '/auth/login', null, { email: u.email, password: 'Changed@1234' })).status, 200);
    assert.equal((await api('POST', '/auth/login', null, { email: u.email, password: u.password })).status, 401);
  });

  qa('EXP-PRO-006', 'Wrong current password leaves the password unchanged', async (ev) => {
    const api = traced(t.call, ev);
    const u = await t.register('QA Pw Wrong');
    const r = await api('PATCH', '/me', u.token, { currentPassword: 'Nope@12345', newPassword: 'Changed@1234' });
    assert.equal(r.status, 400);
    assert.equal(r.body.message, 'Current password is incorrect');
    assert.equal((await api('POST', '/auth/login', null, { email: u.email, password: u.password })).status, 200);
  });
});

