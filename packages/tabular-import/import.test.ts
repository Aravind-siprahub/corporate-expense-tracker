import assert from 'node:assert/strict';
import test from 'node:test';
import { write, utils } from 'xlsx';
import { detectMapping, readCsv, readExcel, type ImportSheet } from './index';
import { accountFields, prepareAccounts, type AccountField } from './accounts';

const preview = (sheet: ImportSheet, codes: string[] = [], ignore = false) =>
  prepareAccounts(
    sheet,
    detectMapping(sheet.headers, accountFields),
    codes,
    ignore
  );

test('CSV preserves source row numbers, account identifiers, and quoted text', () => {
  const [sheet] = readCsv(
    '\uFEFFGL code;Account title;Notes\r\n0010;Travel;"Rail; local\r\nroad"\r\n\r\n0011;Hotel;"Said ""yes"""'
  );
  const result = preview(sheet);
  assert.deepEqual(
    result.rows.map((row) => row.line),
    [2, 5]
  );
  assert.match(result.csv ?? '', /0010,Travel,"Rail; local\r\nroad",/);
  assert.match(result.csv ?? '', /0011,Hotel,"Said ""yes""",/);
  assert.throws(() => readCsv('code,name\nA,"Unclosed'), /unclosed/i);
  assert.throws(() => readCsv('code,name\nA,"Name"extra'), /closing quote/i);
});

test('ambiguous headings require a manual mapping and extra columns require acknowledgement', () => {
  const [sheet] = readCsv('Code,GL code,Name,Extra\nA,B,Travel,note');
  assert.equal(
    detectMapping<AccountField>(sheet.headers, accountFields).code,
    undefined
  );
  assert.equal(preview(sheet).csv, null);
  const mapping = { code: 0, name: 2 };
  assert.equal(prepareAccounts(sheet, mapping, []).csv, null);
  assert.match(
    prepareAccounts(sheet, mapping, [], true).csv ?? '',
    /A,Travel,,/
  );
  assert.equal(
    prepareAccounts(sheet, { code: 0, name: 0 }, [], true).csv,
    null
  );
});

test('duplicate codes, existing codes, missing parents, loops and missing names are reported', () => {
  const [sheet] = readCsv(
    'code,name,parentCode\nA,Travel,B\nB,Hotel,A\nC,,MISSING\nD,First,\nd,Second,\nEX,Existing,'
  );
  const result = preview(sheet, ['EX']);
  assert.equal(result.invalid, 6);
  assert.equal(result.csv, null);
  assert.match(result.rows[0].issues.join(' '), /loop/);
  assert.match(result.rows[2].issues.join(' '), /name.*Parent/);
  assert.match(result.rows[3].issues.join(' '), /more than once/);
  assert.match(result.rows[5].issues.join(' '), /already exists/);
});

test('500 rows can be prepared and an over-limit sheet is refused as a whole', () => {
  const data = Array.from({ length: 500 }, (_, i) => `A${i},Travel ${i}`).join(
    '\n'
  );
  assert.ok(preview(readCsv(`code,name\n${data}`)[0]).csv);
  const large = preview(readCsv(`code,name\n${data}\nB,One more`)[0]);
  assert.equal(large.rows.length, 501);
  assert.equal(large.csv, null);
  assert.match(large.errors.join(' '), /500 accounts/);
});

test('rejects UTF-8 data that fits the character limit but exceeds the JSON request limit', () => {
  const data = Array.from(
    { length: 400 },
    (_, i) => `A${i},Travel,${'旅'.repeat(100)}`
  ).join('\n');
  const result = preview(readCsv(`code,name,description\n${data}`)[0]);
  assert.equal(result.invalid, 0);
  assert.equal(result.csv, null);
  assert.match(result.errors.join(' '), /size limit/);
});

for (const [extension, bookType] of [
  ['xlsx', 'xlsx'],
  ['xls', 'biff8'],
] as const) {
  test(`${extension} parses worksheet names, padded codes, typed dates and numbers, and literal text`, async () => {
    const book = utils.book_new();
    const sheet = utils.aoa_to_sheet([
      ['code', 'name', 'description'],
      [10, 'Travel', '0012'],
    ]);
    sheet.A2.z = '0000';
    utils.book_append_sheet(book, sheet, 'Accounts');
    utils.book_append_sheet(
      book,
      utils.aoa_to_sheet(
        [
          ['Date', 'Amount', 'GSTIN'],
          [new Date(Date.UTC(2026, 0, 5)), 1234.5, '00TEXT-ID'],
        ],
        { cellDates: true }
      ),
      'Typed data'
    );
    const bytes = new Uint8Array(write(book, { type: 'array', bookType }));
    const sheets = await readExcel(bytes, `test.${extension}`);
    assert.deepEqual(
      sheets.map((entry) => entry.name),
      ['Accounts', 'Typed data']
    );
    assert.match(preview(sheets[0]).csv ?? '', /0010,Travel,0012,/);
    const [date, amount, gstin] = sheets[1].rows[0].cells;
    assert.ok(date.value instanceof Date);
    assert.match(date.value.toISOString(), /^2026-01-05/);
    assert.equal(amount.value, 1234.5);
    assert.equal(gstin.value, '00TEXT-ID');
  });
}

test('Excel formula cells cannot be imported as cached values', async () => {
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet([
    ['code', 'name'],
    ['A', 'Travel'],
  ]);
  sheet.A2.f = '"A"';
  utils.book_append_sheet(book, sheet, 'Accounts');
  const [parsed] = await readExcel(
    new Uint8Array(write(book, { type: 'array', bookType: 'xlsx' })),
    'formula.xlsx'
  );
  const result = preview(parsed);
  assert.equal(result.csv, null);
  assert.match(result.rows[0].issues.join(' '), /formula/);
});

test('rejects a mislabeled or broken workbook', async () => {
  await assert.rejects(
    readExcel(new Uint8Array([1, 2, 3]), 'fake.xls'),
    /valid/
  );
  await assert.rejects(
    readExcel(new Uint8Array([0x50, 0x4b]), 'broken.xlsx'),
    /archive/
  );
});
