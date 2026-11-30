import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCorporateEnvironment } from '../src/guard';

const ok = {
  APP_ID: 'corporate',
  DATABASE_URL: 'postgresql://u:p@127.0.0.1:5433/corp_expense_dev',
} as NodeJS.ProcessEnv;

test('guard accepts a corporate environment', () => {
  assert.doesNotThrow(() => assertCorporateEnvironment(ok));
});
test('guard rejects wrong or missing APP_ID', () => {
  assert.throws(() => assertCorporateEnvironment({ ...ok, APP_ID: 'family' }));
  assert.throws(() => assertCorporateEnvironment({ ...ok, APP_ID: undefined }));
});
test('guard rejects a database without the corp marker', () => {
  assert.throws(() => assertCorporateEnvironment({ ...ok, DATABASE_URL: 'postgresql://u:p@h/neondb' }));
});
test('guard rejects missing or invalid DATABASE_URL', () => {
  assert.throws(() => assertCorporateEnvironment({ ...ok, DATABASE_URL: undefined }));
  assert.throws(() => assertCorporateEnvironment({ ...ok, DATABASE_URL: 'not a url' }));
});
test('guard rejects a forbidden host', () => {
  assert.throws(() =>
    assertCorporateEnvironment({ ...ok, FORBIDDEN_DB_HOSTS: 'other.example.com, 127.0.0.1' }),
  );
});
test('guard also checks the unpooled URL', () => {
  assert.throws(() =>
    assertCorporateEnvironment({ ...ok, DATABASE_URL_UNPOOLED: 'postgresql://u:p@h/neondb' }),
  );
});
test('guard with CORPORATE_DB_MARKER requires the corporate project reference', () => {
  const sb = { APP_ID: 'corporate', CORPORATE_DB_MARKER: 'abcdcorp123' } as NodeJS.ProcessEnv;
  assert.doesNotThrow(() =>
    assertCorporateEnvironment({ ...sb, DATABASE_URL: 'postgresql://postgres.abcdcorp123:p@aws-0-ap-south-1.pooler.supabase.com:6543/postgres' }),
  );
  assert.doesNotThrow(() =>
    assertCorporateEnvironment({ ...sb, DATABASE_URL: 'postgresql://postgres:p@db.abcdcorp123.supabase.co:5432/postgres' }),
  );
  assert.throws(() =>
    assertCorporateEnvironment({ ...sb, DATABASE_URL: 'postgresql://postgres.otherproject:p@aws-0-ap-south-1.pooler.supabase.com:6543/postgres' }),
  );
});
