import assert from 'node:assert/strict';
import test from 'node:test';
import { accountRowsToCsv } from '../src/lib/accountImport.ts';

test('account sheet exports the exact import fields and retains leading zeroes and parent codes', () => {
  assert.equal(
    accountRowsToCsv([
      { code: '0010', name: 'Travel', description: '', parentCode: '' },
      {
        code: '0011',
        name: 'Local travel',
        description: 'Taxi, rail and "other"',
        parentCode: '0010',
      },
    ]),
    'code,name,description,parentCode\r\n0010,Travel,,\r\n0011,Local travel,"Taxi, rail and ""other""",0010'
  );
});

test('empty rows are skipped and partial rows are kept for server validation', () => {
  const empty = { code: '', name: ' ', description: '', parentCode: '' };
  assert.equal(accountRowsToCsv([empty]), '');
  assert.equal(
    accountRowsToCsv([empty, { ...empty, code: '0020' }]),
    'code,name,description,parentCode\r\n0020,,,'
  );
});
