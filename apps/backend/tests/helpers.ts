// Shared test setup. The tests start the real Express app on a random port and talk to it over HTTP,
// against the database in DATABASE_URL (the local corporate Postgres), using freshly created users and
// organisations that are deleted afterwards. (Audit log rows stay: the table is insert-only by design.)
//
// Run:  corepack yarn workspace @repo/backend test
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { randomBytes } from 'crypto';

// Never send real email from tests, and make sure the settings the app needs exist.
// (Set before the app is imported, because the app reads them when it loads.)
process.env.ENTRA_TENANT_ID = '';
process.env.ENTRA_CLIENT_ID = '';
process.env.ENTRA_CLIENT_SECRET = '';
process.env.MAIL_SENDER = '';
process.env.JWT_SECRET ||= randomBytes(24).toString('base64');
process.env.PAYMENT_ENCRYPTION_KEY ||= randomBytes(32).toString('base64');

export type Api = { status: number; body: any; headers: Headers };
export type Role = 'EMPLOYEE' | 'MANAGER' | 'FINANCE_ADMIN';

export interface TestUser {
  id: string;
  token: string;
  email: string;
  password: string;
  /** Set once the user belongs to an organisation. */
  memberId?: string;
  orgId?: string;
}

export interface Ctx {
  baseUrl: string;
  prisma: any;
  call: (method: string, path: string, token?: string | null, body?: unknown) => Promise<Api>;
  register: (name: string) => Promise<TestUser>;
  /** Creates an organisation directly in the database (there is no self-service sign-up) with `admin` as finance admin. */
  createOrg: (admin: TestUser, name: string) => Promise<string>;
  /** Adds `user` to the admin's organisation through the real invite flow. */
  addMember: (admin: TestUser, user: TestUser, role: Role, managerId?: string | null) => Promise<void>;
  close: () => Promise<void>;
}

export async function startApp(): Promise<Ctx> {
  const { app } = await import('../src/index.js');
  // The db package's types describe `.default` as the module itself; at runtime it is the Prisma client (Ctx.prisma is `any` too).
  const prisma = ((await import('@repo/db')) as any).default as Ctx['prisma'];
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];
  const stamp = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
  let n = 0;

  const call: Ctx['call'] = async (method, path, token, body) => {
    const res = await fetch(baseUrl + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed, headers: res.headers };
  };

  const register: Ctx['register'] = async (name) => {
    const email = `corptest-${stamp}-${++n}@example.test`;
    const password = `Test-Pass-${randomBytes(4).toString('hex')}`;
    const r = await call('POST', '/auth/register', null, { name, email, password });
    if (r.status !== 201) throw new Error(`register failed: ${JSON.stringify(r.body)}`);
    createdUserIds.push(r.body.user.id);
    return { id: r.body.user.id, token: r.body.token, email, password };
  };

  const createOrg: Ctx['createOrg'] = async (admin, name) => {
    const org = await prisma.organization.create({
      data: { name, members: { create: { userId: admin.id, role: 'FINANCE_ADMIN' } } },
      include: { members: true },
    });
    createdOrgIds.push(org.id);
    admin.orgId = org.id;
    admin.memberId = org.members[0].id;
    return org.id;
  };

  const addMember: Ctx['addMember'] = async (admin, user, role, managerId) => {
    const inv = await call('POST', '/corp/employees/invite', admin.token, { email: user.email, role, managerId });
    if (inv.status !== 201) throw new Error(`invite failed: ${JSON.stringify(inv.body)}`);
    const acc = await call('POST', '/corp/invites/accept', user.token, { code: inv.body.code });
    if (acc.status !== 200) throw new Error(`join failed: ${JSON.stringify(acc.body)}`);
    user.memberId = acc.body.memberId;
    user.orgId = acc.body.id;
  };

  const close = async () => {
    // Removing an organisation removes its members and invites; users can then be removed.
    await prisma.organization.deleteMany({ where: { id: { in: createdOrgIds } } });
    await prisma.passwordReset.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await new Promise<void>((r) => server.close(() => r()));
    await prisma.$disconnect();
  };

  return { baseUrl, prisma, call, register, createOrg, addMember, close };
}
