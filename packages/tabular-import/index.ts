export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 5000;
const MAX_COLUMNS = 100;
const MAX_EXPANDED_BYTES = 64 * 1024 * 1024;

function checkZipBudget(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const lower = Math.max(0, end - 65_535);
  for (; end >= lower; end--) {
    if (
      view.getUint32(end, true) === 0x06054b50 &&
      end + 22 + view.getUint16(end + 20, true) === bytes.length
    )
      break;
  }
  if (
    end < lower ||
    view.getUint16(end + 4, true) ||
    view.getUint16(end + 6, true)
  ) {
    throw new Error('This Excel file has an invalid or unsupported archive.');
  }
  const entries = view.getUint16(end + 10, true);
  const directorySize = view.getUint32(end + 12, true);
  let entry = view.getUint32(end + 16, true);
  const directoryEnd = entry + directorySize;
  if (entries > 1000 || directoryEnd > end)
    throw new Error('The Excel archive is too large or invalid.');
  let expanded = 0;
  for (let i = 0; i < entries; i++) {
    if (entry + 46 > directoryEnd || view.getUint32(entry, true) !== 0x02014b50)
      throw new Error('The Excel archive is invalid.');
    expanded += view.getUint32(entry + 24, true);
    if (expanded > MAX_EXPANDED_BYTES)
      throw new Error('The Excel file expands beyond the import limit.');
    entry +=
      46 +
      view.getUint16(entry + 28, true) +
      view.getUint16(entry + 30, true) +
      view.getUint16(entry + 32, true);
  }
  if (entry !== directoryEnd) throw new Error('The Excel archive is invalid.');
}

export interface Cell {
  value: string | number | boolean | Date;
  display: string;
  issue?: string;
}

export interface SourceRow {
  line: number;
  cells: Cell[];
}

export interface ImportSheet {
  name: string;
  headers: string[];
  rows: SourceRow[];
}

export type Mapping<K extends string> = Partial<Record<K, number>>;
export interface ImportField<K extends string> {
  key: K;
  label: string;
  aliases?: readonly string[];
  required?: boolean;
}

const textCell = (value: string): Cell => ({ value, display: value });
const populated = (cell?: Cell) =>
  Boolean(cell && (cell.issue || cell.display.trim()));
const normalise = (value: string) =>
  value.toLowerCase().replace(/[^a-z0-9]/g, '');

export function detectMapping<K extends string>(
  headers: string[],
  fields: readonly ImportField<K>[]
): Mapping<K> {
  const mapping: Mapping<K> = {};
  for (const field of fields) {
    const names = [field.key, field.label, ...(field.aliases ?? [])].map(
      normalise
    );
    const matches = headers.flatMap((header, index) =>
      names.includes(normalise(header)) ? [index] : []
    );
    if (matches.length === 1) mapping[field.key] = matches[0];
  }
  return mapping;
}

export function mappingProblems<K extends string>(
  sheet: ImportSheet,
  fields: readonly ImportField<K>[],
  mapping: Mapping<K>,
  ignoreExtra: boolean
) {
  const errors: string[] = [];
  const used = new Set<number>();
  for (const field of fields) {
    const index = mapping[field.key];
    if (index == null) {
      if (field.required)
        errors.push(`Map the required field “${field.label}”.`);
    } else if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= sheet.headers.length
    ) {
      errors.push(`Select a valid column for “${field.label}”.`);
    } else if (used.has(index)) {
      errors.push('Each source column can be mapped only once.');
    } else used.add(index);
  }
  if (!ignoreExtra) {
    const extra = sheet.headers.flatMap((header, i) =>
      !used.has(i) && sheet.rows.some((row) => populated(row.cells[i]))
        ? [header || `Column ${i + 1}`]
        : []
    );
    if (extra.length)
      errors.push(
        `Unmapped columns contain data: ${extra.join(', ')}. Map them or explicitly ignore them.`
      );
  }
  return errors;
}

function toSheet(name: string, rows: SourceRow[]): ImportSheet | null {
  const first = rows.findIndex((row) => row.cells.some(populated));
  if (first < 0) return null;
  const header = rows[first];
  if (header.cells.some((cell) => cell.issue))
    throw new Error(`The header of “${name}” contains a formula or an error.`);
  const data = rows.slice(first + 1).filter((row) => row.cells.some(populated));
  const width = Math.max(
    header.cells.length,
    ...data.map((row) => row.cells.length)
  );
  return {
    name,
    headers: Array.from(
      { length: width },
      (_, index) => header.cells[index]?.display.trim() ?? ''
    ),
    rows: data,
  };
}

function delimiterFor(text: string) {
  const counts = new Map([
    [',', 0],
    [';', 0],
    ['\t', 0],
  ]);
  let quoted = false;
  for (const char of text.trimStart()) {
    if (char === '"') quoted = !quoted;
    if (!quoted && (char === '\n' || char === '\r')) break;
    if (!quoted && counts.has(char)) counts.set(char, counts.get(char)! + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}

export function readCsv(text: string): ImportSheet[] {
  if (text.length > MAX_FILE_BYTES)
    throw new Error('This file exceeds the 5 MB limit.');
  text = text.replace(/^\uFEFF/, '');
  if (/[\u0000\uFFFD]/.test(text))
    throw new Error('Save this file as CSV UTF-8 and try again.');
  const delimiter = delimiterFor(text);
  const rows: SourceRow[] = [];
  let cells: Cell[] = [];
  let value = '';
  let inQuote = false;
  let afterQuote = false;
  let line = 1;
  let firstLine = line;
  const pushCell = () => {
    if (cells.length === MAX_COLUMNS)
      throw new Error(`A file can contain at most ${MAX_COLUMNS} columns.`);
    cells.push(textCell(value));
    value = '';
    afterQuote = false;
  };
  const pushRow = () => {
    if (rows.length > MAX_ROWS)
      throw new Error(`A file can contain at most ${MAX_ROWS} data rows.`);
    pushCell();
    rows.push({ cells, line: firstLine });
    cells = [];
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inQuote) {
      if (char === '"' && text[index + 1] === '"') {
        value += '"';
        index++;
      } else if (char === '"') {
        inQuote = false;
        afterQuote = true;
      } else {
        value += char;
        if (char === '\n' || (char === '\r' && text[index + 1] !== '\n'))
          line++;
      }
    } else if (char === delimiter) {
      pushCell();
    } else if (char === '\n' || char === '\r') {
      pushRow();
      if (char === '\r' && text[index + 1] === '\n') index++;
      firstLine = ++line;
    } else if (afterQuote) {
      throw new Error(`Line ${line} has text after a closing quote.`);
    } else if (char === '"') {
      if (value) throw new Error(`Line ${line} has an unexpected quote.`);
      inQuote = true;
    } else value += char;
  }
  if (inQuote)
    throw new Error(`Line ${firstLine} has an unclosed quoted value.`);
  if (cells.length || value || afterQuote) pushRow();
  const result = toSheet('CSV', rows);
  if (!result) throw new Error('The file has no header or data.');
  return [result];
}

export async function readExcel(
  bytes: Uint8Array,
  fileName: string
): Promise<ImportSheet[]> {
  if (bytes.byteLength > MAX_FILE_BYTES)
    throw new Error('This file exceeds the 5 MB limit.');
  const xlsx = /\.xlsx$/i.test(fileName);
  const xls = /\.xls$/i.test(fileName);
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const compound =
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0;
  const biff = bytes[0] === 0x09 && [0x00, 0x02, 0x04, 0x08].includes(bytes[1]);
  if (!((xlsx && zip) || (xls && (compound || biff))))
    throw new Error('Choose a valid .xlsx or .xls workbook.');
  if (xlsx) checkZipBudget(bytes);

  const { read, utils } = await import('xlsx');
  let book: ReturnType<typeof read>;
  try {
    book = read(bytes, {
      type: 'array',
      cellDates: true,
      cellFormula: true,
      sheetStubs: true,
      sheetRows: MAX_ROWS + 2,
    });
  } catch {
    throw new Error('Could not read this Excel workbook. Check that it opens in Excel and does not require a password.');
  }
  if (book.SheetNames.length > 30)
    throw new Error('Choose a workbook with no more than 30 sheets.');
  const sheets: ImportSheet[] = [];
  let cellsRead = 0;
  for (const name of book.SheetNames) {
    const source = book.Sheets[name];
    if (source['!type'] && source['!type'] !== 'sheet') continue;
    const reference = source['!fullref'] ?? source['!ref'];
    if (!reference) continue;
    const bounds = utils.decode_range(reference);
    if (bounds.e.r > MAX_ROWS || bounds.e.c - bounds.s.c >= MAX_COLUMNS) {
      throw new Error(
        `“${name}” exceeds the ${MAX_ROWS}-row or ${MAX_COLUMNS}-column limit.`
      );
    }
    cellsRead += (bounds.e.r - bounds.s.r + 1) * (bounds.e.c - bounds.s.c + 1);
    if (cellsRead > 500_000)
      throw new Error(
        'This workbook contains too many cells. Split it into smaller workbooks.'
      );
    const rows: SourceRow[] = [];
    for (let row = bounds.s.r; row <= bounds.e.r; row++) {
      const cells: Cell[] = [];
      for (let column = bounds.s.c; column <= bounds.e.c; column++) {
        const cell = source[utils.encode_cell({ r: row, c: column })];
        if (cell?.f || cell?.F) {
          cells.push({
            ...textCell(cell.w ?? ''),
            issue: 'Replace the formula with its value before importing.',
          });
        } else if (cell?.t === 'e') {
          cells.push({
            ...textCell(cell.w ?? ''),
            issue: 'Fix the spreadsheet error before importing.',
          });
        } else if (!cell || cell.v == null) {
          cells.push(textCell(''));
        } else {
          cells.push({ value: cell.v, display: cell.w ?? String(cell.v) });
        }
      }
      rows.push({ cells, line: row + 1 });
    }
    const sheet = toSheet(name, rows);
    if (sheet) sheets.push(sheet);
  }
  if (!sheets.length)
    throw new Error('The workbook has no sheets with importable data.');
  return sheets;
}
