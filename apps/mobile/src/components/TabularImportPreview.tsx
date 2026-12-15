import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { ImportField } from '@repo/tabular-import';
import type { useTabularImport } from '@repo/tabular-import/react';
import { Btn, Chip, Notice } from '../ui';

const PAGE_SIZE = 15;

export function TabularImportPreview<K extends string>({
  fields,
  importer,
  preview,
  busy,
  onImport,
}: {
  fields: readonly ImportField<K>[];
  importer: ReturnType<typeof useTabularImport<K>>;
  preview: {
    errors: string[];
    invalid: number;
    csv: string | null;
    rows: { line: number; values: Record<K, string>; issues: string[] }[];
  };
  busy: boolean;
  onImport: (csv: string) => void;
}) {
  const [editField, setEditField] = useState<K | null>(null);
  const [page, setPage] = useState(0);
  const sheet = importer.sheet;
  const pages = Math.max(1, Math.ceil(preview.rows.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);

  return (
    <View className="gap-3">
      <Text
        accessibilityRole="header"
        className="text-base font-semibold text-slate-900"
      >
        Review import
      </Text>
      {importer.sheets.length > 1 && (
        <>
          <Text className="text-sm text-slate-600">
            Choose one worksheet to import.
          </Text>
          <ScrollView horizontal contentContainerStyle={{ gap: 8 }}>
            {importer.sheets.map((candidate, index) => (
              <Chip
                key={candidate.name}
                label={candidate.name}
                active={index === importer.sheetIndex}
                onPress={() => {
                  if (!busy) {
                    importer.select(index);
                    setPage(0);
                    setEditField(null);
                  }
                }}
              />
            ))}
          </ScrollView>
        </>
      )}
      {fields.map((field) => {
        const index = importer.mapping[field.key];
        const label =
          index == null
            ? 'Not mapped'
            : sheet.headers[index] || `Column ${index + 1}`;
        return (
          <View key={field.key} className="gap-2">
            <Btn
              label={`${field.label}${field.required ? ' *' : ''}: ${label}`}
              variant="ghost"
              disabled={busy}
              onPress={() =>
                setEditField(editField === field.key ? null : field.key)
              }
            />
            {editField === field.key && (
              <ScrollView horizontal contentContainerStyle={{ gap: 8 }}>
                <Chip
                  label="Not mapped"
                  active={index == null}
                  onPress={() => {
                    if (!busy) {
                      importer.setColumn(field.key, undefined);
                      setEditField(null);
                    }
                  }}
                />
                {sheet.headers.map((header, column) => (
                  <Chip
                    key={column}
                    label={`${column + 1}. ${header || 'Untitled column'}`}
                    active={column === index}
                    onPress={() => {
                      if (!busy) {
                        importer.setColumn(field.key, column);
                        setEditField(null);
                      }
                    }}
                  />
                ))}
              </ScrollView>
            )}
          </View>
        );
      })}
      <Chip
        label="Ignore unmapped columns"
        active={importer.ignoreExtra}
        onPress={() => {
          if (!busy) importer.setIgnoreExtra(!importer.ignoreExtra);
        }}
      />
      {preview.errors.length > 0 && (
        <Notice error={preview.errors.join('\n')} />
      )}
      <Text className="text-sm font-semibold text-slate-800">
        {preview.rows.length} rows · {preview.invalid} with errors
      </Text>
      <View className="divide-y divide-slate-100 rounded-xl border border-slate-200">
        {preview.rows
          .slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
          .map((row) => (
            <View
              key={row.line}
              className={`gap-1 p-3 ${row.issues.length ? 'bg-rose-50' : ''}`}
            >
              <Text className="text-xs font-semibold text-slate-700">
                Row {row.line}
              </Text>
              {fields.map((field) => (
                <Text key={field.key} className="text-sm text-slate-800">
                  {field.label}: {row.values[field.key] || '—'}
                </Text>
              ))}
              {row.issues.map((issue, index) => (
                <Text key={index} className="text-xs text-rose-700">
                  {issue}
                </Text>
              ))}
            </View>
          ))}
      </View>
      {pages > 1 && (
        <View className="flex-row flex-wrap items-center gap-2">
          <Btn
            label="Previous"
            variant="ghost"
            disabled={busy || currentPage === 0}
            onPress={() => setPage(currentPage - 1)}
          />
          <Text className="text-xs text-slate-600">
            {currentPage + 1} of {pages}
          </Text>
          <Btn
            label="Next"
            variant="ghost"
            disabled={busy || currentPage + 1 >= pages}
            onPress={() => setPage(currentPage + 1)}
          />
        </View>
      )}
      <Btn
        label={busy ? 'Importing…' : 'Confirm import'}
        disabled={busy || !preview.csv}
        onPress={() => {
          if (preview.csv) onImport(preview.csv);
        }}
      />
    </View>
  );
}
