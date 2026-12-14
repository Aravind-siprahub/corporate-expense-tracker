import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, type Ctx } from './helpers';

// Supabase exposes every table in the public schema through its REST API using the roles "anon" and
// "authenticated". Row level security with no policies must make all of them invisible to those roles.
// (On a plain Postgres without those roles the checks are skipped.)
describe('row level security', () => {
  let t: Ctx;
  let rolesExist = false;
  before(async () => {
    t = await startApp();
    const r = await t.prisma.$queryRaw`select count(*)::int as n from pg_roles where rolname in ('anon','authenticated')`;
    rolesExist = r[0].n === 2;
  });
  after(async () => t.close());

  it('every table in public has RLS enabled', async () => {
    const rows = await t.prisma.$queryRaw`
      select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`;
    assert.deepEqual(rows, []);
  });

  it('there are no policies that open any table to the public roles', async () => {
    const r = await t.prisma.$queryRaw`select count(*)::int as n from pg_policies where schemaname = 'public'`;
    assert.equal(r[0].n, 0);
  });

  for (const role of ['anon', 'authenticated']) {
    it(`${role} sees no rows in any table`, async (ctx) => {
      if (!rolesExist) return ctx.skip('Supabase roles not present');
      const user = await t.register('RlsProbe');
      await t.createOrg(user, 'RLS Probe Org');
      const tables = [
        'ChannelIdentity',
        'ChannelLinkCode',
        'InboundMessage',
        'SimulatedMessage',
        'ConversationState',
        'Reimbursement',
        'Receipt',
        'Approval',
        'PolicyViolation',
        'Policy',
        'GlAccount',
        'Expense',
        'User',
        'OrgMember',
        'Organization',
        'EmployeeInvite',
        'AuditLog',
        'PasswordReset',
        '_prisma_migrations',
      ];
      for (const tbl of tables) {
        const n = await t.prisma.$transaction(async (tx: any) => {
          await tx.$executeRawUnsafe(`SET LOCAL ROLE ${role}`);
          const r = await tx.$queryRawUnsafe(`select count(*)::int as n from public."${tbl}"`);
          return r[0].n;
        });
        assert.equal(n, 0, `${role} can read ${tbl}`);
      }
    });
  }
});
