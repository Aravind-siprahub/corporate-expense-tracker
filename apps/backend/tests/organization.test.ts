import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, type Ctx, type TestUser } from './helpers';

// Phase 3+4: organisations, roles, hierarchy, invites, audit.
describe('organisations and roles', () => {
  let t: Ctx;
  let fin: TestUser, mgr: TestUser, emp: TestUser, emp2: TestUser, outsider: TestUser;
  let finB: TestUser;

  before(async () => {
    t = await startApp();
    [fin, mgr, emp, emp2, outsider, finB] = await Promise.all(
      ['Fin', 'Mgr', 'Emp', 'Emp2', 'Outsider', 'FinB'].map((n) => t.register(n)),
    );
    await t.createOrg(fin, 'Acme Pvt Ltd');
    await t.addMember(fin, mgr, 'MANAGER');
    await t.addMember(fin, emp, 'EMPLOYEE', mgr.memberId);
    await t.addMember(fin, emp2, 'EMPLOYEE'); // no manager
    await t.createOrg(finB, 'Other Corp');
  });
  after(async () => t.close());

  it('a user with no organisation is rejected from corporate routes', async () => {
    assert.equal((await t.call('GET', '/corp/organization', outsider.token)).status, 403);
    assert.equal((await t.call('GET', '/corp/organization')).status, 401);
  });

  it('login and /me report the organisation and role', async () => {
    for (const [user, role] of [[fin, 'FINANCE_ADMIN'], [mgr, 'MANAGER'], [emp, 'EMPLOYEE']] as const) {
      const login = await t.call('POST', '/auth/login', null, { email: user.email, password: user.password });
      assert.equal(login.status, 200, JSON.stringify(login.body));
      const profile = await t.call('GET', '/me', login.body.token);
      assert.equal(profile.status, 200);
      assert.equal(profile.body.organization.role, role);
      assert.equal(profile.body.organization.name, 'Acme Pvt Ltd');
    }
    assert.equal((await t.call('GET', '/me', outsider.token)).body.organization, null);
  });

  describe('role matrix', () => {
    it('everyone in the org can read the organisation; only finance can edit it', async () => {
      for (const u of [fin, mgr, emp]) assert.equal((await t.call('GET', '/corp/organization', u.token)).status, 200);
      assert.equal((await t.call('PATCH', '/corp/organization', emp.token, { name: 'X Co' })).status, 403);
      assert.equal((await t.call('PATCH', '/corp/organization', mgr.token, { name: 'X Co' })).status, 403);
      const ok = await t.call('PATCH', '/corp/organization', fin.token, { legalName: 'Acme Private Limited' });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.legalName, 'Acme Private Limited');
    });

    it('employee cannot list people, invite or change anyone', async () => {
      assert.equal((await t.call('GET', '/corp/employees', emp.token)).status, 403);
      assert.equal((await t.call('POST', '/corp/employees/invite', emp.token, { email: 'a@b.test' })).status, 403);
      assert.equal((await t.call('PATCH', `/corp/employees/${emp2.memberId}`, emp.token, { role: 'MANAGER' })).status, 403);
      assert.equal((await t.call('GET', '/corp/invites', emp.token)).status, 403);
    });

    it('manager sees only self and direct reports; cannot administer', async () => {
      const r = await t.call('GET', '/corp/employees', mgr.token);
      assert.equal(r.status, 200);
      const ids = r.body.map((m: any) => m.id).sort();
      assert.deepEqual(ids, [mgr.memberId, emp.memberId].sort());
      assert.equal((await t.call('POST', '/corp/employees/invite', mgr.token, { email: 'a@b.test' })).status, 403);
      assert.equal((await t.call('PATCH', `/corp/employees/${emp.memberId}`, mgr.token, { role: 'MANAGER' })).status, 403);
    });

    it('finance admin sees everyone in the organisation and nobody else', async () => {
      const r = await t.call('GET', '/corp/employees', fin.token);
      const ids = r.body.map((m: any) => m.id);
      assert.equal(ids.length, 4);
      assert.ok(!ids.includes(finB.memberId));
    });
  });

  describe('organisation isolation', () => {
    it('another organisation\'s member id is "not found", for changes and for invites', async () => {
      assert.equal((await t.call('PATCH', `/corp/employees/${finB.memberId}`, fin.token, { role: 'EMPLOYEE' })).status, 404);
      assert.equal((await t.call('PATCH', `/corp/employees/${emp.memberId}`, finB.token, { active: false })).status, 404);
      const invB = await t.call('POST', '/corp/employees/invite', finB.token, { email: 'zz@example.test' });
      assert.equal((await t.call('DELETE', `/corp/invites/${invB.body.id}`, fin.token)).status, 404);
    });
    it('cannot pick a manager from another organisation', async () => {
      const r = await t.call('PATCH', `/corp/employees/${emp2.memberId}`, fin.token, { managerId: finB.memberId });
      assert.equal(r.status, 400);
    });
    it('a user cannot be in two organisations', async () => {
      const inv = await t.call('POST', '/corp/employees/invite', finB.token, { email: emp.email });
      const r = await t.call('POST', '/corp/invites/accept', emp.token, { code: inv.body.code });
      assert.equal(r.status, 409);
    });
  });

  describe('hierarchy and safeguards', () => {
    it('rejects a person as their own manager and reporting loops', async () => {
      assert.equal((await t.call('PATCH', `/corp/employees/${mgr.memberId}`, fin.token, { managerId: mgr.memberId })).status, 400);
      // emp reports to mgr, so mgr reporting to emp would be a loop.
      assert.equal((await t.call('PATCH', `/corp/employees/${mgr.memberId}`, fin.token, { managerId: emp.memberId })).status, 400);
    });
    it('can reassign a manager and clear it', async () => {
      const a = await t.call('PATCH', `/corp/employees/${emp2.memberId}`, fin.token, { managerId: mgr.memberId });
      assert.equal(a.body.managerId, mgr.memberId);
      const b = await t.call('PATCH', `/corp/employees/${emp2.memberId}`, fin.token, { managerId: null });
      assert.equal(b.body.managerId, null);
    });
    it('refuses to remove or demote the last finance admin, and self-deactivation', async () => {
      assert.equal((await t.call('PATCH', `/corp/employees/${fin.memberId}`, fin.token, { role: 'MANAGER' })).status, 409);
      assert.equal((await t.call('PATCH', `/corp/employees/${fin.memberId}`, fin.token, { active: false })).status, 400);
    });
    it('a second finance admin makes demotion possible; deactivated people lose access', async () => {
      const x = await t.register('Fin2');
      await t.addMember(fin, x, 'FINANCE_ADMIN');
      assert.equal((await t.call('PATCH', `/corp/employees/${fin.memberId}`, x.token, { role: 'MANAGER' })).status, 200);
      assert.equal((await t.call('PATCH', `/corp/employees/${fin.memberId}`, x.token, { role: 'FINANCE_ADMIN' })).status, 200);
      assert.equal((await t.call('PATCH', `/corp/employees/${x.memberId}`, fin.token, { active: false })).status, 200);
      assert.equal((await t.call('GET', '/corp/organization', x.token)).status, 403);
    });
    it('rejects empty or unknown fields', async () => {
      assert.equal((await t.call('PATCH', `/corp/employees/${emp.memberId}`, fin.token, {})).status, 400);
      assert.equal((await t.call('PATCH', `/corp/employees/${emp.memberId}`, fin.token, { role: 'ROOT' })).status, 400);
      assert.equal((await t.call('PATCH', `/corp/employees/${emp.memberId}`, fin.token, { userId: 'x' })).status, 400);
    });
  });

  describe('invites', () => {
    it('code works only for the invited email, once, and locks after 5 wrong tries', async () => {
      const a = await t.register('Newbie');
      const wrongPerson = await t.register('Wrong');
      const inv = await t.call('POST', '/corp/employees/invite', fin.token, { email: a.email, role: 'EMPLOYEE' });
      assert.equal(inv.status, 201);
      // someone else's account cannot use the code
      assert.equal((await t.call('POST', '/corp/invites/accept', wrongPerson.token, { code: inv.body.code })).status, 400);
      for (let i = 0; i < 5; i++) {
        assert.equal((await t.call('POST', '/corp/invites/accept', a.token, { code: 'AAAA-BBBB' })).status, 400);
      }
      // locked now, even with the right code
      assert.equal((await t.call('POST', '/corp/invites/accept', a.token, { code: inv.body.code })).status, 400);
      // a fresh invite replaces it and works once
      const inv2 = await t.call('POST', '/corp/employees/invite', fin.token, { email: a.email });
      assert.equal((await t.call('POST', '/corp/invites/accept', a.token, { code: inv2.body.code })).status, 200);
      const b = await t.register('Replay');
      assert.equal((await t.call('POST', '/corp/invites/accept', b.token, { code: inv2.body.code })).status, 400);
    });
    it('revoked and expired invites are rejected', async () => {
      const a = await t.register('Revoked');
      const inv = await t.call('POST', '/corp/employees/invite', fin.token, { email: a.email });
      assert.equal((await t.call('DELETE', `/corp/invites/${inv.body.id}`, fin.token)).status, 204);
      assert.equal((await t.call('POST', '/corp/invites/accept', a.token, { code: inv.body.code })).status, 400);

      const inv2 = await t.call('POST', '/corp/employees/invite', fin.token, { email: a.email });
      await t.prisma.employeeInvite.update({ where: { id: inv2.body.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      assert.equal((await t.call('POST', '/corp/invites/accept', a.token, { code: inv2.body.code })).status, 400);
    });
    it('the link token works only for the invited email', async () => {
      const a = await t.register('Linked');
      const other = await t.register('Other');
      const inv = await t.call('POST', '/corp/employees/invite', fin.token, { email: a.email, role: 'MANAGER' });
      const token = new URL(inv.body.joinLink).searchParams.get('token');
      assert.equal((await t.call('POST', '/corp/invites/accept', other.token, { token })).status, 403);
      const ok = await t.call('POST', '/corp/invites/accept', a.token, { token });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.role, 'MANAGER');
    });
    it('the invite stores only a hash of the code', async () => {
      const inv = await t.call('POST', '/corp/employees/invite', fin.token, { email: 'hash-check@example.test' });
      const row = await t.prisma.employeeInvite.findUnique({ where: { id: inv.body.id } });
      assert.ok(!JSON.stringify(row).includes(inv.body.code.replace('-', '')));
    });
  });

  describe('audit log', () => {
    it('records changes with who/what, and is insert-only at the database', async () => {
      await t.call('PATCH', `/corp/employees/${emp.memberId}`, fin.token, { employeeCode: 'E-001' });
      const rows = await t.prisma.auditLog.findMany({
        where: { organizationId: fin.orgId, action: 'employee.updated', entityId: emp.memberId },
      });
      assert.ok(rows.length >= 1);
      assert.equal(rows[0].actorId, fin.memberId);
      await assert.rejects(t.prisma.auditLog.update({ where: { id: rows[0].id }, data: { action: 'x' } }), /insert-only/);
      await assert.rejects(t.prisma.auditLog.delete({ where: { id: rows[0].id } }), /insert-only/);
    });
  });

  it('GSTIN is validated on the organisation', async () => {
    assert.equal((await t.call('PATCH', '/corp/organization', fin.token, { gstin: '12ABCDE1234F1Z5' })).status, 400);
    assert.equal((await t.call('PATCH', '/corp/organization', fin.token, { gstin: '27AAPFU0939F1ZV' })).status, 200);
    assert.equal((await t.call('PATCH', '/corp/organization', fin.token, { gstin: null })).status, 200);
  });
});
