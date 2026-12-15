import { useRef, useState } from 'react';
import {
  detectMapping,
  MAX_FILE_BYTES,
  readCsv,
  readExcel,
  type ImportField,
  type ImportSheet,
  type Mapping,
} from './index';

export interface ImportFile {
  name: string;
  size?: number;
  text: () => Promise<string>;
  bytes: () => Promise<Uint8Array>;
}

export function useTabularImport<K extends string>(
  fields: readonly ImportField<K>[]
) {
  const [sheets, setSheets] = useState<ImportSheet[]>([]);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [mapping, setMapping] = useState<Mapping<K>>({});
  const [ignoreExtra, setIgnoreExtra] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const request = useRef(0);

  const select = (index: number, available = sheets) => {
    setSheetIndex(index);
    setMapping(detectMapping(available[index].headers, fields));
    setIgnoreExtra(false);
  };
  const reset = () => {
    request.current++;
    setSheets([]);
    setMapping({});
    setIgnoreExtra(false);
    setError(null);
    setLoading(false);
  };
  const load = async (read: () => ImportSheet[] | Promise<ImportSheet[]>) => {
    reset();
    const current = request.current;
    setLoading(true);
    try {
      const result = await read();
      if (request.current !== current) return;
      setSheets(result);
      select(0, result);
    } catch (cause) {
      if (request.current === current)
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not read the import file.'
        );
    } finally {
      if (request.current === current) setLoading(false);
    }
  };
  const openFile = (file: ImportFile, type: 'csv' | 'excel') =>
    load(async () => {
      if (file.size != null && file.size > MAX_FILE_BYTES)
        throw new Error('Choose a file no larger than 5 MB.');
      if (type === 'csv' && /\.csv$/i.test(file.name))
        return readCsv(await file.text());
      if (type === 'excel' && /\.xlsx?$/i.test(file.name))
        return readExcel(await file.bytes(), file.name);
      throw new Error(
        type === 'csv'
          ? 'Choose a .csv file.'
          : 'Choose a .xlsx or .xls workbook.'
      );
    });
  const setColumn = (field: K, column: number | undefined) =>
    setMapping((current) => ({ ...current, [field]: column }));
  return {
    sheets,
    sheet: sheets[sheetIndex],
    sheetIndex,
    select,
    mapping,
    setColumn,
    ignoreExtra,
    setIgnoreExtra,
    error,
    loading,
    openFile,
    openCsv: (text: string) => load(() => readCsv(text)),
    reset,
  };
}
