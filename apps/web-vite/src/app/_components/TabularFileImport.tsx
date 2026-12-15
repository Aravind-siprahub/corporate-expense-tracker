import { useRef, useState } from 'react';
import type { ImportField, ImportSheet, Mapping } from '@repo/tabular-import';
import { useTabularImport } from '@repo/tabular-import/react';
import { Notice, btn, btnGhost, input } from './Shell';

interface Preview<K extends string> {
  rows: { line: number; values: Record<K, string>; issues: string[] }[];
  errors: string[];
  invalid: number;
  csv: string | null;
}
const PAGE_SIZE = 25;

export function TabularFileImport<K extends string>({
  fields,
  prepare,
  onImport,
  onReset,
  busy,
  ready,
  error,
  problems,
  result,
}: {
  fields: readonly ImportField<K>[];
  prepare: (
    sheet: ImportSheet,
    mapping: Mapping<K>,
    ignore: boolean
  ) => Preview<K>;
  onImport: (csv: string) => Promise<unknown>;
  onReset: () => void;
  busy: boolean;
  ready: boolean;
  error: unknown;
  problems: { line: number; message: string }[];
  result: string | null;
}) {
  const importer = useTabularImport(fields);
  const [csvText, setCsvText] = useState('');
  const [page, setPage] = useState(0);
  const csvInput = useRef<HTMLInputElement>(null);
  const excelInput = useRef<HTMLInputElement>(null);
  const preview =
    importer.sheet &&
    prepare(importer.sheet, importer.mapping, importer.ignoreExtra);
  const pages = Math.max(1, Math.ceil((preview?.rows.length ?? 0) / PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);

  const open = (file: File, type: 'csv' | 'excel') => {
    onReset();
    setPage(0);
    void importer.openFile(
      {
        name: file.name,
        size: file.size,
        text: () => file.text(),
        bytes: async () => new Uint8Array(await file.arrayBuffer()),
      },
      type
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <input
          ref={csvInput}
          type="file"
          accept=".csv"
          className="hidden"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) open(file, 'csv');
          }}
        />
        <input
          ref={excelInput}
          type="file"
          accept=".xlsx,.xls"
          className="hidden"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) open(file, 'excel');
          }}
        />
        <button
          type="button"
          className={btnGhost}
          disabled={busy || importer.loading}
          onClick={() => csvInput.current?.click()}
        >
          Import CSV
        </button>
        <button
          type="button"
          className={btnGhost}
          disabled={busy || importer.loading}
          onClick={() => excelInput.current?.click()}
        >
          Import Excel
        </button>
      </div>
      <Notice error={importer.error} />
      <Notice error={error} />
      {result && <Notice tone="success">{result}</Notice>}
      {importer.loading && (
        <p role="status" className="text-sm text-slate-600">
          Reading file…
        </p>
      )}
      {!preview && !importer.loading && (
        <>
          <textarea
            className={`${input} font-mono text-xs`}
            rows={4}
            value={csvText}
            aria-label="Paste CSV contents"
            placeholder={fields.map(({ key }) => key).join(',')}
            onChange={(event) => setCsvText(event.target.value)}
          />
          <button
            type="button"
            className={btnGhost}
            disabled={busy || !csvText.trim()}
            onClick={() => {
              onReset();
              setPage(0);
              void importer.openCsv(csvText);
            }}
          >
            Preview pasted CSV
          </button>
        </>
      )}
      {preview && (
        <>
          <fieldset disabled={busy} className="space-y-2">
            <legend className="text-sm font-semibold text-slate-900">
              Review column mappings
            </legend>
            {importer.sheets.length > 1 && (
              <label className="block text-xs text-slate-600">
                Worksheet to import
                <select
                  className={input}
                  value={importer.sheetIndex}
                  onChange={(event) => {
                    importer.select(Number(event.target.value));
                    setPage(0);
                    onReset();
                  }}
                >
                  {importer.sheets.map((sheet, index) => (
                    <option key={sheet.name} value={index}>
                      {sheet.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {fields.map((field) => (
              <label key={field.key} className="block text-xs text-slate-600">
                {field.label}
                {field.required ? ' (required)' : ''}
                <select
                  className={input}
                  value={importer.mapping[field.key] ?? ''}
                  onChange={(event) => {
                    importer.setColumn(
                      field.key,
                      event.target.value === ''
                        ? undefined
                        : Number(event.target.value)
                    );
                    onReset();
                  }}
                >
                  <option value="">Not mapped</option>
                  {importer.sheet.headers.map((header, index) => (
                    <option key={index} value={index}>
                      {index + 1}. {header || 'Untitled column'}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={importer.ignoreExtra}
                onChange={(event) => {
                  importer.setIgnoreExtra(event.target.checked);
                  onReset();
                }}
              />{' '}
              Ignore unmapped columns
            </label>
          </fieldset>
          {preview.errors.length > 0 && (
            <ul
              role="alert"
              className="list-disc rounded-xl bg-rose-50 p-3 pl-7 text-sm text-rose-800"
            >
              {preview.errors.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
          <p role="status" className="text-sm font-semibold text-slate-800">
            {preview.rows.length} rows · {preview.invalid} with errors
          </p>
          <div className="overflow-auto rounded-xl border border-slate-200">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-slate-100">
                <tr>
                  <th className="p-2">Row</th>
                  {fields.map(({ key, label }) => (
                    <th key={key} className="p-2">
                      {label}
                    </th>
                  ))}
                  <th className="p-2">Validation</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows
                  .slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
                  .map((row) => (
                    <tr
                      key={row.line}
                      className={
                        row.issues.length
                          ? 'border-t border-rose-100 bg-rose-50'
                          : 'border-t border-slate-100'
                      }
                    >
                      <td className="p-2">{row.line}</td>
                      {fields.map(({ key }) => (
                        <td key={key} className="break-words p-2">
                          {row.values[key] || '—'}
                        </td>
                      ))}
                      <td className="min-w-32 p-2">
                        {row.issues.length ? row.issues.join(' ') : 'Ready'}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                className={btnGhost}
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                Previous
              </button>
              <span className="text-xs">
                {currentPage + 1} of {pages}
              </span>
              <button
                type="button"
                className={btnGhost}
                disabled={currentPage + 1 >= pages}
                onClick={() => setPage(currentPage + 1)}
              >
                Next
              </button>
            </div>
          )}
          <button
            type="button"
            className={btn}
            disabled={!preview.csv || busy || !ready}
            onClick={async () => {
              if (!preview.csv) return;
              try {
                await onImport(preview.csv);
                importer.reset();
                setCsvText('');
              } catch {
                /* The server errors are shown below. */
              }
            }}
          >
            {busy ? 'Importing…' : 'Confirm import'}
          </button>
        </>
      )}
      {problems.length > 0 && (
        <ul
          role="alert"
          className="max-h-56 list-disc overflow-auto pl-5 text-sm text-rose-800"
        >
          {problems.map((problem, index) => (
            <li key={index}>
              Row {preview?.rows[problem.line - 2]?.line ?? problem.line}:{' '}
              {problem.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
