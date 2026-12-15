export const ACCOUNT_IMPORT_FIELDS = [
  {
    key: 'code',
    label: 'Account code',
    required: true,
    width: 112,
    maxLength: 20,
  },
  {
    key: 'name',
    label: 'Account name',
    required: true,
    width: 186,
    maxLength: 120,
  },
  {
    key: 'description',
    label: 'Description',
    required: false,
    width: 200,
    maxLength: 300,
  },
  {
    key: 'parentCode',
    label: 'Parent code',
    required: false,
    width: 112,
    maxLength: 20,
  },
] as const;

export type AccountImportRow = Record<
  (typeof ACCOUNT_IMPORT_FIELDS)[number]['key'],
  string
>;

export function accountRowsToCsv(rows: AccountImportRow[]): string {
  const keys = ACCOUNT_IMPORT_FIELDS.map(({ key }) => key);
  const values = rows
    .map((row) => keys.map((key) => row[key].trim()))
    .filter((cells) => cells.some(Boolean));
  if (!values.length) return '';
  const escape = (cell: string) =>
    /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
  return [
    keys.join(','),
    ...values.map((cells) => cells.map(escape).join(',')),
  ].join('\r\n');
}
