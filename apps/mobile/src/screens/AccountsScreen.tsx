import { useRef, useState } from 'react';
import {
  Alert,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { File } from 'expo-file-system';
import { accountFields, prepareAccounts } from '@repo/tabular-import/accounts';
import { useTabularImport } from '@repo/tabular-import/react';
import { TabularImportPreview } from '../components/TabularImportPreview';
import {
  ACCOUNT_IMPORT_MAX_ROWS,
  ImportAccountsSchema,
} from '@repo/validators';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Plus,
  Upload,
  X,
} from 'lucide-react-native';
import { ApiError, api } from '../lib/api';
import {
  ACCOUNT_IMPORT_FIELDS,
  accountRowsToCsv,
  type AccountImportRow,
} from '../lib/accountImport';
import type { GlAccount } from '../lib/types';
import {
  Btn,
  Chip,
  Field,
  Loading,
  Notice,
  Panel,
  Screen,
  colors,
  useMe,
} from '../ui';

const emptyImportRow = (id: number): AccountImportRow & { id: number } => ({
  id,
  code: '',
  name: '',
  description: '',
  parentCode: '',
});

function orderTree(list: GlAccount[]): { a: GlAccount; depth: number }[] {
  const byParent = new Map<string | null, GlAccount[]>();
  const ids = new Set(list.map((a) => a.id));
  for (const a of list) {
    const key = a.parentId && ids.has(a.parentId) ? a.parentId : null;
    byParent.set(key, [...(byParent.get(key) ?? []), a]);
  }
  const out: { a: GlAccount; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const a of byParent.get(parent) ?? []) {
      out.push({ a, depth });
      walk(a.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function AccountsScreen() {
  const qc = useQueryClient();
  const me = useMe();
  const role = me.data?.organization?.role;

  const list = useQuery({
    queryKey: ['accounts'],
    queryFn: () => api<GlAccount[]>('GET', '/corp/accounts'),
    enabled: role === 'FINANCE_ADMIN',
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ['accounts'] });

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [parentId, setParentId] = useState('');
  const [editing, setEditing] = useState<GlAccount | null>(null);
  const [csv, setCsv] = useState('');
  const [importMode, setImportMode] = useState<'sheet' | 'csv'>('sheet');
  const [importRows, setImportRows] = useState(() => [emptyImportRow(1)]);
  const nextImportRowId = useRef(2);
  const [pickingFile, setPickingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const importer = useTabularImport(accountFields);
  const preview =
    importer.sheet &&
    prepareAccounts(
      importer.sheet,
      importer.mapping,
      (list.data ?? []).map((account) => account.code),
      importer.ignoreExtra
    );
  const importPayload =
    importMode === 'sheet' ? accountRowsToCsv(importRows) : csv;
  const [importResult, setImportResult] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api('POST', '/corp/accounts', {
        code: code.trim().toUpperCase(),
        name: name.trim(),
        description: description.trim() || null,
        parentId: parentId || null,
      }),
    onSuccess: () => {
      setCode('');
      setName('');
      setDescription('');
      setParentId('');
      setShowCreate(false);
      refresh();
    },
  });

  const update = useMutation({
    mutationFn: (v: { id: string; patch: Record<string, unknown> }) =>
      api('PATCH', `/corp/accounts/${v.id}`, v.patch),
    onSuccess: () => {
      setEditing(null);
      refresh();
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api('DELETE', `/corp/accounts/${id}`),
    onSuccess: refresh,
  });

  const importCsv = useMutation({
    mutationFn: (payload: string) => {
      const parsed = ImportAccountsSchema.safeParse({ csv: payload });
      if (!parsed.success)
        throw new Error(
          'The import is too large. Split it into smaller batches and try again.'
        );
      return api<{ created: number }>(
        'POST',
        '/corp/accounts/import',
        parsed.data
      );
    },
    onSuccess: (r) => {
      importer.reset();
      setImportResult(`Imported ${r.created} accounts.`);
      setCsv('');
      setImportRows([emptyImportRow(nextImportRowId.current++)]);
      refresh();
    },
    onError: () => setImportResult(null),
  });
  const resetImportFeedback = () => {
    importer.reset();
    importCsv.reset();
    setImportResult(null);
    setFileError(null);
  };
  const chooseFile = async (type: 'csv' | 'excel') => {
    setPickingFile(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
      });
      if (result.canceled || !result.assets[0]) return;
      resetImportFeedback();
      const file = result.assets[0];
      await importer.openFile(
        {
          name: file.name,
          size: file.size,
          text: () => FileSystem.readAsStringAsync(file.uri),
          bytes: async () =>
            new Uint8Array(await new File(file.uri).arrayBuffer()),
        },
        type
      );
    } catch {
      setFileError('Could not open the file. Try selecting it again.');
    } finally {
      setPickingFile(false);
    }
  };

  if (me.isLoading) {
    return (
      <Screen title="Chart of accounts">
        <Loading />
      </Screen>
    );
  }

  if (role !== 'FINANCE_ADMIN') {
    return (
      <Screen title="Chart of accounts">
        <Panel>
          <Text className="text-sm text-slate-600">
            The Chart of Accounts is managed by finance admins.
          </Text>
        </Panel>
      </Screen>
    );
  }

  const rows = orderTree(list.data ?? []);
  const term = search.trim().toLowerCase();
  const visibleRows = term
    ? rows.filter(
        ({ a }) =>
          a.id === editing?.id ||
          `${a.code} ${a.name}`.toLowerCase().includes(term)
      )
    : rows;
  const problems =
    importCsv.error instanceof ApiError
      ? (importCsv.error.data?.problems ?? [])
      : [];

  return (
    <Screen
      title="Chart of accounts"
      subtitle="Create and manage the accounts used to group expenses."
      onRefresh={() => list.refetch()}
      refreshing={list.isRefetching}
    >
      <Notice
        error={list.error}
        onRetry={() => void list.refetch()}
        retrying={list.isFetching}
      />
      <Notice error={update.error ?? remove.error} />
      {create.isSuccess && (
        <Notice tone="success" onDismiss={create.reset}>
          Account created.
        </Notice>
      )}
      <View className="flex-row flex-wrap gap-2">
        <Btn
          label={showCreate ? 'Close create form' : 'Create account'}
          icon={Plus}
          disabled={create.isPending || importCsv.isPending || pickingFile}
          onPress={() => {
            create.reset();
            setShowCreate(!showCreate);
            setShowImport(false);
          }}
        />
        <Btn
          label={showImport ? 'Close import' : 'Import accounts'}
          variant="ghost"
          icon={Upload}
          disabled={create.isPending || importCsv.isPending || pickingFile}
          onPress={() => {
            setShowImport(!showImport);
            setShowCreate(false);
          }}
        />
      </View>

      {!showCreate && !showImport && (
        <Panel
          title={list.data ? `Accounts (${rows.length})` : 'Accounts'}
          icon={BookOpen}
          tone="purple"
        >
          {rows.length > 0 && (
            <View className="mb-2">
              <Field
                accessibilityLabel="Search accounts"
                placeholder="Search by account name or code"
                value={search}
                onChangeText={setSearch}
              />
            </View>
          )}
          {list.isLoading ? (
            <Loading />
          ) : list.isError && !list.data ? null : rows.length === 0 ? (
            <Text className="text-sm text-slate-500">
              No accounts yet. Create an account or import your chart from CSV.
            </Text>
          ) : visibleRows.length === 0 ? (
            <Text className="py-3 text-sm text-slate-500">
              No accounts match this search.
            </Text>
          ) : (
            <View className="divide-y divide-slate-100">
              {visibleRows.map(({ a, depth }) => (
                <View
                  key={a.id}
                  className="py-1.5"
                  style={{ paddingLeft: term ? 0 : Math.min(depth, 3) * 12 }}
                >
                  {editing?.id === a.id ? (
                    <View className="gap-2.5">
                      <Field
                        label="Code"
                        value={editing.code}
                        editable={a.expenseCount === 0}
                        autoCapitalize="characters"
                        onChangeText={(t) =>
                          setEditing({ ...editing, code: t.toUpperCase() })
                        }
                      />
                      <Field
                        label="Name"
                        value={editing.name}
                        onChangeText={(t) =>
                          setEditing({ ...editing, name: t })
                        }
                      />
                      <Field
                        label="Description (optional)"
                        value={editing.description ?? ''}
                        onChangeText={(t) =>
                          setEditing({ ...editing, description: t })
                        }
                        placeholder="What belongs here?"
                      />
                      <View className="flex-row gap-2">
                        <View className="flex-1">
                          <Btn
                            label="Save"
                            disabled={update.isPending}
                            onPress={() =>
                              update.mutate({
                                id: a.id,
                                patch: {
                                  name: editing.name.trim(),
                                  description:
                                    editing.description?.trim() || null,
                                  ...(a.expenseCount === 0
                                    ? {
                                        code: editing.code.trim().toUpperCase(),
                                      }
                                    : {}),
                                },
                              })
                            }
                          />
                        </View>
                        <View className="flex-1">
                          <Btn
                            label="Cancel"
                            variant="ghost"
                            onPress={() => setEditing(null)}
                          />
                        </View>
                      </View>
                    </View>
                  ) : (
                    <View>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${a.name}, account ${a.code}${a.active ? '' : ', inactive'}`}
                        accessibilityState={{ expanded: expandedId === a.id }}
                        onPress={() =>
                          setExpandedId(expandedId === a.id ? null : a.id)
                        }
                        className="flex-row items-center gap-3 rounded-xl px-1 py-2.5 active:bg-slate-50"
                      >
                        <View className="min-w-0 flex-1">
                          <Text className="text-sm font-semibold text-slate-800">
                            {a.name}
                          </Text>
                          <Text className="mt-0.5 text-xs text-slate-500">
                            {a.code}
                            {!a.active ? ' · Inactive' : ''}
                          </Text>
                        </View>
                        {expandedId === a.id ? (
                          <ChevronDown size={18} color={colors.chevron} />
                        ) : (
                          <ChevronRight size={18} color={colors.chevron} />
                        )}
                      </Pressable>
                      {expandedId === a.id && (
                        <View className="gap-2 rounded-xl bg-slate-50 p-3">
                          {a.description ? (
                            <Text className="text-sm text-slate-600">
                              {a.description}
                            </Text>
                          ) : null}
                          <View className="flex-row flex-wrap gap-2">
                            <Chip
                              label="Edit"
                              active={false}
                              onPress={() => setEditing(a)}
                            />
                            <Chip
                              label={a.active ? 'Deactivate' : 'Activate'}
                              active={false}
                              onPress={() =>
                                update.mutate({
                                  id: a.id,
                                  patch: { active: !a.active },
                                })
                              }
                            />
                            {a.expenseCount === 0 && (
                              <Chip
                                label="Delete"
                                active={false}
                                onPress={() =>
                                  Alert.alert(
                                    'Delete account?',
                                    `Delete ${a.code} ${a.name}?`,
                                    [
                                      { text: 'Cancel', style: 'cancel' },
                                      {
                                        text: 'Delete',
                                        style: 'destructive',
                                        onPress: () => remove.mutate(a.id),
                                      },
                                    ]
                                  )
                                }
                              />
                            )}
                          </View>
                        </View>
                      )}
                    </View>
                  )}
                </View>
              ))}
            </View>
          )}
        </Panel>
      )}

      {showCreate && (
        <Panel title="New account" icon={Plus} tone="green">
          <View className="gap-3">
            <Notice error={create.error} />
            <Field
              label="Account code"
              value={code}
              onChangeText={(t) => setCode(t.toUpperCase())}
              autoCapitalize="characters"
              maxLength={20}
              placeholder="6120"
            />
            <Field
              label="Account name"
              value={name}
              onChangeText={setName}
              maxLength={120}
              placeholder="Local travel"
            />
            <Field
              label="Description (optional)"
              value={description}
              onChangeText={setDescription}
              maxLength={300}
              placeholder="Taxi, auto, metro for work trips"
            />
            <View>
              <Text className="mb-1.5 text-xs font-medium text-slate-500">
                Parent account (optional)
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8 }}
              >
                <Chip
                  label="Top level"
                  active={!parentId}
                  onPress={() => setParentId('')}
                />
                {(list.data ?? []).map((a) => (
                  <Chip
                    key={a.id}
                    label={`${a.code} ${a.name}`}
                    active={parentId === a.id}
                    onPress={() => setParentId(a.id)}
                  />
                ))}
              </ScrollView>
            </View>
            <Btn
              label={create.isPending ? 'Creating…' : 'Save account'}
              disabled={
                create.isPending ||
                code.trim().length < 1 ||
                name.trim().length < 2
              }
              onPress={() => create.mutate()}
            />
          </View>
        </Panel>
      )}

      {showImport && (
        <Panel title="Import accounts" icon={Upload} tone="amber">
          <View className="gap-3">
            <View className="flex-row flex-wrap gap-2">
              <Chip
                label="Enter rows"
                active={importMode === 'sheet'}
                onPress={() => {
                  if (importCsv.isPending || pickingFile) return;
                  resetImportFeedback();
                  setImportMode('sheet');
                }}
              />
              <Chip
                label="CSV file or text"
                active={importMode === 'csv'}
                onPress={() => {
                  if (importCsv.isPending || pickingFile) return;
                  resetImportFeedback();
                  setImportMode('csv');
                }}
              />
            </View>
            <View className="flex-row flex-wrap gap-2">
              <Btn
                label="Import CSV"
                variant="ghost"
                disabled={pickingFile || importCsv.isPending}
                onPress={() => void chooseFile('csv')}
              />
              <Btn
                label="Import Excel"
                variant="ghost"
                disabled={pickingFile || importCsv.isPending}
                onPress={() => void chooseFile('excel')}
              />
            </View>
            {pickingFile && <Loading />}
            {!preview &&
              (importMode === 'sheet' ? (
                <>
                  <Text className="text-xs text-slate-600">
                    Enter one account per row. Code and name are required. Swipe
                    across to see the optional columns.
                  </Text>
                  <ScrollView horizontal keyboardShouldPersistTaps="handled">
                    <View className="overflow-hidden rounded-xl border border-slate-200">
                      <View className="flex-row items-center bg-slate-100 py-2.5">
                        <Text className="w-10 text-center text-xs font-semibold text-slate-600">
                          #
                        </Text>
                        {ACCOUNT_IMPORT_FIELDS.map((field) => (
                          <Text
                            key={field.key}
                            style={{ width: field.width }}
                            className="px-2 text-xs font-semibold text-slate-700"
                          >
                            {field.label}
                            {field.required ? ' *' : ''}
                          </Text>
                        ))}
                        <View className="w-10" />
                      </View>
                      {importRows.map((row, index) => (
                        <View
                          key={row.id}
                          className="flex-row items-center border-t border-slate-200 bg-white"
                        >
                          <Text className="w-10 text-center text-xs text-slate-500">
                            {index + 1}
                          </Text>
                          {ACCOUNT_IMPORT_FIELDS.map((field) => (
                            <TextInput
                              key={field.key}
                              style={{ width: field.width }}
                              className="min-h-11 border-l border-slate-200 px-2 text-sm text-slate-900"
                              accessibilityLabel={`Row ${index + 1}, ${field.label}`}
                              value={row[field.key]}
                              maxLength={field.maxLength}
                              autoCapitalize={
                                field.key === 'code' ||
                                field.key === 'parentCode'
                                  ? 'characters'
                                  : 'sentences'
                              }
                              editable={!importCsv.isPending}
                              onChangeText={(value) => {
                                resetImportFeedback();
                                setImportRows((current) =>
                                  current.map((entry) =>
                                    entry.id === row.id
                                      ? { ...entry, [field.key]: value }
                                      : entry
                                  )
                                );
                              }}
                            />
                          ))}
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Remove row ${index + 1}`}
                            disabled={
                              importRows.length === 1 || importCsv.isPending
                            }
                            className="h-11 w-10 items-center justify-center"
                            onPress={() => {
                              resetImportFeedback();
                              setImportRows((current) =>
                                current.filter((entry) => entry.id !== row.id)
                              );
                            }}
                          >
                            <X
                              size={16}
                              color={
                                importRows.length === 1
                                  ? colors.faint
                                  : colors.muted
                              }
                            />
                          </Pressable>
                        </View>
                      ))}
                    </View>
                  </ScrollView>
                  <Btn
                    label="Add row"
                    icon={Plus}
                    variant="ghost"
                    disabled={
                      importCsv.isPending ||
                      importRows.length >= ACCOUNT_IMPORT_MAX_ROWS
                    }
                    onPress={() => {
                      const row = emptyImportRow(nextImportRowId.current++);
                      setImportRows((current) => [...current, row]);
                    }}
                  />
                </>
              ) : (
                <>
                  <Text className="text-xs text-slate-600">
                    Paste CSV text with a header row. You can review the column
                    mappings before importing.
                  </Text>
                  <Field
                    label="CSV contents"
                    value={csv}
                    editable={!importCsv.isPending && !pickingFile}
                    onChangeText={(value) => {
                      resetImportFeedback();
                      setCsv(value);
                    }}
                    multiline
                    placeholder="code,name,description,parentCode"
                  />
                </>
              ))}
            <Notice error={fileError} />
            <Notice error={importer.error} />
            <Notice error={importCsv.error} />
            {problems.length > 0 && (
              <View className="rounded-xl border border-rose-200 bg-rose-50 p-3">
                {problems.map((p, i) => (
                  <Text key={i} className="text-xs text-rose-700">
                    Row {preview?.rows[p.line - 2]?.line ?? p.line}: {p.message}
                  </Text>
                ))}
              </View>
            )}
            {importResult ? (
              <Notice tone="success">{importResult}</Notice>
            ) : null}
            {preview ? (
              <>
                <Btn
                  label="Back to entry"
                  variant="ghost"
                  disabled={importCsv.isPending}
                  onPress={resetImportFeedback}
                />
                <TabularImportPreview
                  fields={accountFields}
                  importer={importer}
                  preview={preview}
                  busy={importCsv.isPending || pickingFile || !list.data}
                  onImport={(payload) => importCsv.mutate(payload)}
                />
              </>
            ) : (
              <Btn
                label="Preview accounts"
                disabled={
                  importCsv.isPending ||
                  pickingFile ||
                  importer.loading ||
                  !importPayload.trim()
                }
                onPress={() => {
                  resetImportFeedback();
                  void importer.openCsv(importPayload);
                }}
              />
            )}
          </View>
        </Panel>
      )}
    </Screen>
  );
}
