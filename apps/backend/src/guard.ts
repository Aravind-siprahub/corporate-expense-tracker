// Startup guard: this API must only ever run against the CORPORATE database.
// It fails closed (throws) when anything looks wrong, so a misconfigured deploy cannot touch another system.
//
//  1. APP_ID must be exactly "corporate".
//  2. DATABASE_URL must carry the corporate marker. Hosted Postgres such as Supabase always names its database
//     "postgres", so the marker is either "corp" in the database name, or the value of CORPORATE_DB_MARKER
//     (for Supabase: the NEW corporate project's reference id) appearing in the host or user name.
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
  const marker = (env.CORPORATE_DB_MARKER ?? '').trim().toLowerCase();
  const hostAndUser = `${url.hostname}${decodeURIComponent(url.username)}`.toLowerCase();
  if (marker) {
    if (!hostAndUser.includes(marker)) {
      throw new Error('Refusing to start: DATABASE_URL does not belong to the corporate project (CORPORATE_DB_MARKER).');
    }
  } else if (!dbName.includes('corp')) {
    throw new Error('Refusing to start: the database name must contain "corp", or set CORPORATE_DB_MARKER.');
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
