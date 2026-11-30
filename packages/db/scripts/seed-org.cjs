/**
 * Creates one organisation and its first Finance Admin. There is no self-service company sign-up in the POC.
 *
 *   corepack yarn workspace @repo/db seed:org "Acme Pvt Ltd" admin@acme.test "Meera Admin"
 *
 * If the email already has an account, that account becomes the finance admin. Otherwise an account is created
 * with a random password, printed once (or use SEED_ADMIN_PASSWORD). Refuses to run unless the database name
 * contains "corp" and APP_ID=corporate (same rule as the API).
 */
const path = require('path');
const crypto = require('crypto');
try {
  require('dotenv').config({ path: path.join(__dirname, '../../../.env') });
} catch {
  /* dotenv not available: DATABASE_URL must already be in the environment */
}
const bcrypt = require('bcryptjs');
const { PrismaClient } = require('@prisma/client');

const [orgName, rawEmail, adminName] = process.argv.slice(2);
const email = (rawEmail || '').trim().toLowerCase();
if (!orgName || !email.includes('@') || !adminName) {
  console.error('Usage: seed:org "<organisation name>" <admin email> "<admin name>"');
  process.exit(1);
}
let host = '';
let dbName = '';
try {
  const u = new URL(process.env.DATABASE_URL || '');
  dbName = u.pathname.toLowerCase();
  host = `${u.hostname}${decodeURIComponent(u.username)}`.toLowerCase();
} catch {
  /* handled below */
}
const marker = (process.env.CORPORATE_DB_MARKER || '').trim().toLowerCase();
const looksCorporate = marker ? host.includes(marker) : dbName.includes('corp');
if (process.env.APP_ID !== 'corporate' || !looksCorporate) {
  console.error('Refusing to run: APP_ID must be "corporate" and the database must match the corporate marker.');
  process.exit(1);
}

const prisma = new PrismaClient();

(async () => {
  let user = await prisma.user.findUnique({ where: { email } });
  let password = null;
  if (!user) {
    password = process.env.SEED_ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
    user = await prisma.user.create({
      data: { email, name: adminName, passwordHash: await bcrypt.hash(password, 12) },
    });
  }
  const existing = await prisma.orgMember.findFirst({ where: { userId: user.id, active: true } });
  if (existing) {
    console.error('That user already belongs to an organisation. Nothing changed.');
    process.exit(1);
  }
  const org = await prisma.$transaction(async (tx) => {
    const o = await tx.organization.create({
      data: { name: orgName, members: { create: { userId: user.id, role: 'FINANCE_ADMIN' } } },
      include: { members: true },
    });
    await tx.auditLog.create({
      data: {
        organizationId: o.id,
        actorId: null,
        action: 'organization.seeded',
        entityType: 'Organization',
        entityId: o.id,
        after: { name: orgName, firstFinanceAdminEmail: email },
      },
    });
    return o;
  });
  console.log(`Organisation "${org.name}" created (${org.id}). Finance admin: ${email}`);
  if (password) console.log(`Temporary password (shown once, change it after login): ${password}`);
})()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
