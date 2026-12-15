import {
  ACCOUNT_IMPORT_MAX_ROWS,
  AccountCodeSchema,
  ImportAccountsSchema,
} from '@repo/validators';
import {
  mappingProblems,
  type Cell,
  type ImportField,
  type ImportSheet,
  type Mapping,
} from './index';

export type AccountField = 'code' | 'name' | 'description' | 'parentCode';
export const accountFields = [
  {
    key: 'code',
    label: 'Account code',
    required: true,
    aliases: ['GL code', 'Account number'],
  },
  {
    key: 'name',
    label: 'Account name',
    required: true,
    aliases: ['GL name', 'Account title'],
  },
  {
    key: 'description',
    label: 'Description',
    aliases: ['Account description', 'Notes'],
  },
  {
    key: 'parentCode',
    label: 'Parent code',
    aliases: ['Parent account code', 'Parent account'],
  },
] as const satisfies readonly ImportField<AccountField>[];

interface AccountPreviewRow {
  line: number;
  values: Record<AccountField, string>;
  issues: string[];
}

function textValue(
  cell: Cell | undefined,
  field: AccountField,
  issues: string[]
) {
  if (!cell) return '';
  if (cell.issue) {
    issues.push(`${field}: ${cell.issue}`);
    return cell.display;
  }
  if (typeof cell.value === 'string') return cell.value.trim();
  if (
    typeof cell.value === 'number' &&
    (field === 'code' || field === 'parentCode') &&
    Number.isSafeInteger(cell.value) &&
    cell.value >= 0
  ) {
    return /^0\d+$/.test(cell.display) && Number(cell.display) === cell.value
      ? cell.display
      : String(cell.value);
  }
  issues.push(`${field}: enter a text value.`);
  return cell.display;
}

const escape = (text: string) =>
  /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;

function fitsRequestBody(csv: string) {
  let bytes = 0;
  for (const char of JSON.stringify({ csv })) {
    const code = char.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes <= 100 * 1024;
}

export function prepareAccounts(
  sheet: ImportSheet,
  mapping: Mapping<AccountField>,
  existing: readonly string[],
  ignoreExtra = false
) {
  const errors = mappingProblems(sheet, accountFields, mapping, ignoreExtra);
  if (!sheet.rows.length) errors.push('The sheet has no account rows.');
  if (sheet.rows.length > ACCOUNT_IMPORT_MAX_ROWS)
    errors.push(
      `This import accepts up to ${ACCOUNT_IMPORT_MAX_ROWS} accounts. Split the sheet into smaller files.`
    );
  const existingCodes = new Set(existing.map((code) => code.toUpperCase()));
  const counts = new Map<string, number>();
  const rows: AccountPreviewRow[] = sheet.rows.map(({ line, cells }) => {
    const issues: string[] = [];
    const values = {
      code: textValue(cells[mapping.code ?? -1], 'code', issues).toUpperCase(),
      name: textValue(cells[mapping.name ?? -1], 'name', issues),
      description: textValue(
        cells[mapping.description ?? -1],
        'description',
        issues
      ),
      parentCode: textValue(
        cells[mapping.parentCode ?? -1],
        'parentCode',
        issues
      ).toUpperCase(),
    };
    if (!AccountCodeSchema.safeParse(values.code).success)
      issues.push(
        'Account code must be 1–20 letters, digits, dots, dashes or underscores and start with a letter or digit.'
      );
    else counts.set(values.code, (counts.get(values.code) ?? 0) + 1);
    if (values.name.length < 2 || values.name.length > 120)
      issues.push('Account name must be 2–120 characters.');
    if (values.description.length > 300)
      issues.push('Description must be 300 characters or fewer.');
    if (existingCodes.has(values.code))
      issues.push(`Account code ${values.code} already exists.`);
    if (
      values.parentCode &&
      !AccountCodeSchema.safeParse(values.parentCode).success
    )
      issues.push('Parent account code is invalid.');
    return { line, values, issues };
  });
  const parents = new Map(
    rows
      .filter((row) => counts.get(row.values.code) === 1)
      .map((row) => [row.values.code, row.values.parentCode])
  );
  for (const row of rows) {
    const { code, parentCode } = row.values;
    if ((counts.get(code) ?? 0) > 1)
      row.issues.push(`Account code ${code} appears more than once.`);
    if (
      parentCode &&
      !parents.has(parentCode) &&
      !existingCodes.has(parentCode)
    )
      row.issues.push(
        `Parent ${parentCode} must exist or appear once in this import.`
      );
    const seen = new Set([code]);
    let parent = parentCode;
    while (parent) {
      if (seen.has(parent)) {
        row.issues.push('Parent accounts form a loop.');
        break;
      }
      seen.add(parent);
      parent = parents.get(parent) ?? '';
    }
  }
  const csv = [
    'code,name,description,parentCode',
    ...rows.map((row) =>
      accountFields.map(({ key }) => escape(row.values[key])).join(',')
    ),
  ].join('\r\n');
  if (
    !ImportAccountsSchema.safeParse({ csv }).success ||
    !fitsRequestBody(csv)
  ) {
    errors.push(
      'The mapped import exceeds the size limit. Split it into smaller files.'
    );
  }
  const invalid = rows.filter((row) => row.issues.length > 0).length;
  return { rows, errors, invalid, csv: errors.length || invalid ? null : csv };
}
