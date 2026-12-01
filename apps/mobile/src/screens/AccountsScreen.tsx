import { useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Plus, Upload } from 'lucide-react-native';
import { ApiError, api } from '../lib/api';
import type { GlAccount } from '../lib/types';
import {
  Btn,
  Chip,
  Field,
  Loading,
  Notice,
  Panel,
  Screen,
  useMe,
} from '../ui';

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
  const [importResult, setImportResult] = useState<string | null>(null);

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
    mutationFn: () => api<{ created: number }>('POST', '/corp/accounts/import', { csv }),
    onSuccess: (r) => {
      setImportResult(`Imported ${r.created} accounts.`);
      setCsv('');
      refresh();
    },
    onError: () => setImportResult(null),
  });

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
  const problems =
    importCsv.error instanceof ApiError
      ? (importCsv.error.data?.problems ?? [])
      : [];

  return (
    <Screen
      title="Chart of accounts"
      subtitle="The categories your expenses are coded to. The description helps the AI choose the right one."
      onRefresh={() => list.refetch()}
      refreshing={list.isRefetching}
    >
      <Notice error={list.error ?? update.error ?? remove.error} />

      <Panel title={`Accounts (${rows.length})`} icon={BookOpen} tone="purple">
        {list.isLoading ? (
          <Loading />
        ) : rows.length === 0 ? (
          <Text className="text-sm text-slate-500">
            No accounts yet. Add one below, or import your chart from CSV text.
          </Text>
        ) : (
          <View className="divide-y divide-slate-100">
            {rows.map(({ a, depth }) => (
              <View
                key={a.id}
                className={`py-3 ${a.active ? '' : 'opacity-50'}`}
                style={{ paddingLeft: depth * 16 }}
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
                      onChangeText={(t) => setEditing({ ...editing, name: t })}
                    />
                    <Field
                      label="Description (helps the AI)"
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
                                description: editing.description?.trim() || null,
                                ...(a.expenseCount === 0
                                  ? { code: editing.code.trim().toUpperCase() }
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
                  <View className="gap-2">
                    <View>
                      <Text className="text-sm font-semibold text-slate-800">
                        <Text className="font-mono text-xs text-slate-500">
                          {a.code}{' '}
                        </Text>
                        {a.name}
                        {!a.active ? (
                          <Text className="font-normal text-slate-500">
                            {' '}
                            (inactive)
                          </Text>
                        ) : null}
                      </Text>
                      {a.description ? (
                        <Text className="mt-0.5 text-xs text-slate-500">
                          {a.description}
                        </Text>
                      ) : null}
                    </View>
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
                              'Delete account',
                              `Delete ${a.code} ${a.name}?`,
                              [
                                { text: 'Cancel', style: 'cancel' },
                                {
                                  text: 'Delete',
                                  style: 'destructive',
                                  onPress: () => remove.mutate(a.id),
                                },
                              ],
                            )
                          }
                        />
                      )}
                    </View>
                  </View>
                )}
              </View>
            ))}
          </View>
        )}
      </Panel>

      <Panel title="Add an account" icon={Plus} tone="green">
        <View className="gap-3">
          <Notice error={create.error} />
          <View className="flex-row gap-3">
            <View className="w-28">
              <Field
                label="Code"
                value={code}
                onChangeText={(t) => setCode(t.toUpperCase())}
                autoCapitalize="characters"
                maxLength={20}
                placeholder="6120"
              />
            </View>
            <View className="flex-1">
              <Field
                label="Name"
                value={name}
                onChangeText={setName}
                maxLength={120}
                placeholder="Local travel"
              />
            </View>
          </View>
          <Field
            label="Description (helps the AI)"
            value={description}
            onChangeText={setDescription}
            maxLength={300}
            placeholder="Taxi, auto, metro for work trips"
          />
          <View>
            <Text className="mb-1.5 text-xs font-medium text-slate-500">
              Sits under (optional)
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
            label={create.isPending ? 'Adding…' : 'Add account'}
            disabled={
              create.isPending ||
              code.trim().length < 1 ||
              name.trim().length < 2
            }
            onPress={() => create.mutate()}
          />
        </View>
      </Panel>

      <Panel title="Import from CSV" icon={Upload} tone="amber">
        <View className="gap-3">
          <Text className="text-xs text-slate-500">
            Columns: code,name,description,parentCode. If any row has a problem, nothing is imported and every problem is listed.
          </Text>
          <Field
            label="CSV rows"
            value={csv}
            onChangeText={(t) => {
              setCsv(t);
              setImportResult(null);
            }}
            multiline
            placeholder={'code,name,description,parentCode\n6120,Local travel,"Taxi, auto, metro",'}
          />
          <Notice error={importCsv.error} />
          {problems.length > 0 && (
            <View className="rounded-xl border border-rose-200 bg-rose-50 p-3">
              {problems.map((p, i) => (
                <Text key={i} className="text-xs text-rose-700">
                  • Line {p.line}: {p.message}
                </Text>
              ))}
            </View>
          )}
          {importResult ? (
            <Notice tone="success">{importResult}</Notice>
          ) : null}
          <Btn
            label={importCsv.isPending ? 'Importing…' : 'Import accounts'}
            variant="ghost"
            disabled={importCsv.isPending || !csv.trim()}
            onPress={() => importCsv.mutate()}
          />
        </View>
      </Panel>
    </Screen>
  );
}
