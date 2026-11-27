// Startup guard: this API must only ever run against the CORPORATE database.
// It fails closed (throws) when anything looks wrong, so a misconfigured deploy cannot touch another system.
//
//  1. APP_ID must be exactly "corporate".
//  2. DATABASE_URL must point at a database whose name contains "corp" (the agreed marker).
//  3. The database host must not appear in FORBIDDEN_DB_HOSTS (comma separated, set it to the host of any
//     OTHER system's database on the machines where that is a risk). The value lives in the environment, never in source.

export function assertCorporateEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  if (env.APP_ID !== 'corporate') {
    throw new Error('Refusing to start: APP_ID must be "corporate".');
  }

  const raw = env.DATABASE_URL;
  if (!raw) throw new Error('Refusing to start: DATABASE_URL is not set.');

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Refusing to start: DATABASE_URL is not a valid URL.');
  }

  const dbName = decodeURIComponent(url.pathname.replace(/^\//, '')).toLowerCase();
  if (!dbName.includes('corp')) {
    throw new Error('Refusing to start: the database name must contain "corp" (corporate database marker).');
  }

  const forbidden = (env.FORBIDDEN_DB_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (forbidden.includes(url.hostname.toLowerCase())) {
    throw new Error('Refusing to start: DATABASE_URL points at a forbidden database host.');
  }

  // The unpooled URL (used for migrations) must obey the same rules.
  const direct = env.DATABASE_URL_UNPOOLED;
  if (direct && direct !== raw) {
    assertCorporateEnvironment({ ...env, DATABASE_URL: direct, DATABASE_URL_UNPOOLED: undefined });
  }
}
