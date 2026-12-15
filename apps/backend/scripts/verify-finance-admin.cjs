const { spawnSync } = require('node:child_process');
const { join } = require('node:path');

const databaseUrl = process.env.FINANCE_QA_DATABASE_URL;
let target;
try {
  target = new URL(databaseUrl);
} catch {
  console.error('Set FINANCE_QA_DATABASE_URL to an isolated PostgreSQL test database.');
  process.exit(2);
}
if (
  !['postgres:', 'postgresql:'].includes(target.protocol) ||
  !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) ||
  !/^\/corp_finance_qa(?:_[a-z0-9]+)?$/.test(target.pathname)
) {
  console.error('Finance QA requires a loopback PostgreSQL database named corp_finance_qa with an optional run suffix.');
  process.exit(2);
}

const suites = ['organization', 'approvals', 'reimbursements', 'policies', 'accounts', 'reports', 'auditChain', 'phase14'];
const result = spawnSync(process.execPath, [
  '--import', 'tsx', '--test', '--test-concurrency=1',
  ...suites.map((suite) => join('tests', `${suite}.test.ts`)),
], {
  cwd: join(__dirname, '..'),
  env: {
    ...process.env,
    APP_ID: 'corporate',
    CORPORATE_DB_MARKER: '',
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrl,
  },
  stdio: 'inherit',
});
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
