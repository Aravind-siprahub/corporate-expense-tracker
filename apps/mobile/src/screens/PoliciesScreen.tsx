import { useState } from 'react';
import { Alert, ScrollView, Switch, Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Plus, ShieldCheck, Zap } from 'lucide-react-native';
import { api } from '../lib/api';
import {
  dateString,
  formatAmountInput,
  inr,
  toPaise,
  toRupeesText,
} from '../lib/format';
import {
  POLICY_TYPES,
  SEVERITY_HELP,
  SEVERITY_LABEL,
  type GlAccount,
  type OrgProfile,
  type Policy,
  type PolicySeverity,
  type PolicyType,
  type Violation,
} from '../lib/types';
import { SeverityBadge, ViolationList } from '../CorpWidgets';
import {
  Btn,
  Chip,
  DateField,
  Field,
  Loading,
  Notice,
  Panel,
  Screen,
  colors,
  useMe,
} from '../ui';

function summary(p: Policy): string {
  const t = POLICY_TYPES[p.type];
  const v = p.params[t.field];
  const value = t.unit === 'days' ? `${v} day${v === 1 ? '' : 's'}` : inr(v);
  return `${t.label}: ${value}`;
}

function toParam(type: PolicyType, text: string): number | null {
  if (POLICY_TYPES[type].unit === 'days') {
    const n = Number(text);
    return Number.isInteger(n) && n >= 1 && n <= 30 ? n : null;
  }
  return toPaise(text);
}

export function PoliciesScreen() {
  const qc = useQueryClient();
  const me = useMe();
  const role = me.data?.organization?.role;
  const canEdit = role === 'FINANCE_ADMIN';

  const org = useQuery({
    queryKey: ['organization'],
    queryFn: () => api<OrgProfile>('GET', '/corp/organization'),
    enabled: role === 'MANAGER' || role === 'FINANCE_ADMIN',
  });

  const setAuto = useMutation({
    mutationFn: (on: boolean) =>
      api('PATCH', '/corp/organization', { autoApproveEnabled: on }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['organization'] }),
  });

  const list = useQuery({
    queryKey: ['policies'],
    queryFn: () => api<Policy[]>('GET', '/corp/policies'),
    enabled: role === 'MANAGER' || role === 'FINANCE_ADMIN',
  });

  const accounts = useQuery({
    queryKey: ['accounts'],
    queryFn: () => api<GlAccount[]>('GET', '/corp/accounts'),
    enabled: role === 'MANAGER' || role === 'FINANCE_ADMIN',
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ['policies'] });

  // Add form state
  const [name, setName] = useState('');
  const [type, setType] = useState<PolicyType>('PER_EXPENSE_LIMIT');
  const [value, setValue] = useState('');
  const [severity, setSeverity] = useState<PolicySeverity>('WARN');
  const [scope, setScope] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const meta = POLICY_TYPES[type];

  const create = useMutation({
    mutationFn: (params: Record<string, number>) =>
      api('POST', '/corp/policies', {
        name: name.trim(),
        type,
        params,
        severity,
        glAccountId: scope || null,
      }),
    onSuccess: () => {
      setName('');
      setValue('');
      setScope('');
      refresh();
    },
  });

  // Edit state
  const [editing, setEditing] = useState<{
    p: Policy;
    name: string;
    value: string;
    severity: PolicySeverity;
    scope: string;
  } | null>(null);

  const update = useMutation({
    mutationFn: (v: { id: string; patch: Record<string, unknown> }) =>
      api('PATCH', `/corp/policies/${v.id}`, v.patch),
    onSuccess: () => {
      setEditing(null);
      refresh();
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api('DELETE', `/corp/policies/${id}`),
    onSuccess: refresh,
  });

  // Preview / Test rule state
  const [tAmount, setTAmount] = useState('');
  const [tDate, setTDate] = useState(dateString());
  const [tAccount, setTAccount] = useState('');
  const [tGst, setTGst] = useState(false);
  const [tRule, setTRule] = useState('');
  const [result, setResult] = useState<{ violations: Violation[]; blocked: boolean } | null>(
    null,
  );

  const test = useMutation({
    mutationFn: (amountMinor: number) =>
      api<{ violations: Violation[]; blocked: boolean }>('POST', '/corp/policies/preview', {
        amountMinor,
        expenseDate: tDate,
        glAccountId: tAccount || null,
        supplierGstin: tGst ? '27AAPFU0939F1ZV' : null,
        ruleId: tRule || undefined,
      }),
    onSuccess: setResult,
  });

  if (me.isLoading) {
    return (
      <Screen title="Expense policies">
        <Loading />
      </Screen>
    );
  }

  if (role !== 'MANAGER' && role !== 'FINANCE_ADMIN') {
    return (
      <Screen title="Expense policies">
        <Panel>
          <Text className="text-sm text-slate-600">
            Expense policies are visible to managers and finance admins.
          </Text>
        </Panel>
      </Screen>
    );
  }

  const rules = list.data ?? [];

  return (
    <Screen
      title="Expense policies"
      subtitle={
        canEdit
          ? 'Rules checked when an expense is submitted. You set every limit; nothing is pre-filled.'
          : 'The rules expenses are checked against.'
      }
      onRefresh={() => {
        void list.refetch();
        void org.refetch();
      }}
      refreshing={list.isRefetching}
    >
      <Notice error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
      <Notice error={formError ?? update.error ?? remove.error} />

      {canEdit && (
        <Panel title="Automatic approval" icon={Zap} tone="amber">
          <Text className="mb-3 text-xs text-slate-500">
            Employee receipts require manager approval. Manager receipts are approved automatically after submission checks. Automatic approval can apply to a finance admin?s own expenses within the configured thresholds when no policy requires review. The system can also approve a clean expense from the only active finance admin.
          </Text>
          <Notice error={setAuto.error} />
          <Notice error={org.error} onRetry={() => void org.refetch()} retrying={org.isFetching} />
          <View className="flex-row items-center justify-between">
            <Text className="flex-1 text-sm font-medium text-slate-800">
              Approve clean expenses automatically
            </Text>
            <Switch
              value={org.data?.autoApproveEnabled ?? false}
              disabled={!org.data || setAuto.isPending}
              onValueChange={(v) => setAuto.mutate(v)}
              trackColor={{ false: '#cbd5e1', true: colors.primary }}
            />
          </View>
        </Panel>
      )}

      <Panel title={list.data ? `Rules (${rules.length})` : 'Rules'} icon={ShieldCheck} tone="purple">
        {list.isLoading ? (
          <Loading />
        ) : list.isError && !list.data ? null : rules.length === 0 ? (
          <Text className="text-sm text-slate-500">
            {canEdit
              ? 'No rules yet, so every expense is accepted as it is. Add a rule below.'
              : 'No rules have been set up yet.'}
          </Text>
        ) : (
          <View className="divide-y divide-slate-100">
            {rules.map((p) => (
              <View key={p.id} className={`py-3 ${p.active ? '' : 'opacity-50'}`}>
                {editing?.p.id === p.id ? (
                  <View className="gap-3">
                    <Field
                      label="Name"
                      value={editing.name}
                      onChangeText={(t) => setEditing({ ...editing, name: t })}
                    />
                    <Field
                      label={POLICY_TYPES[p.type].valueLabel}
                      value={editing.value}
                      keyboardType="decimal-pad"
                      onChangeText={(t) =>
                        setEditing({
                          ...editing,
                          value:
                            POLICY_TYPES[p.type].unit === 'days'
                              ? t.replace(/\D/g, '')
                              : formatAmountInput(t),
                        })
                      }
                    />
                    {p.type !== 'APPROVAL_THRESHOLD' && (
                      <View>
                        <Text className="mb-1.5 text-xs font-medium text-slate-500">
                          When broken
                        </Text>
                        <View className="flex-row flex-wrap gap-2">
                          {(Object.keys(SEVERITY_LABEL) as PolicySeverity[]).map((s) => (
                            <Chip
                              key={s}
                              label={SEVERITY_LABEL[s]}
                              active={editing.severity === s}
                              onPress={() => setEditing({ ...editing, severity: s })}
                            />
                          ))}
                        </View>
                      </View>
                    )}
                    <View className="flex-row gap-2">
                      <View className="flex-1">
                        <Btn
                          label="Save"
                          disabled={update.isPending}
                          onPress={() => {
                            const param = toParam(p.type, editing.value);
                            if (param == null) {
                              setFormError('Enter a valid number.');
                              return;
                            }
                            setFormError(null);
                            update.mutate({
                              id: p.id,
                              patch: {
                                name: editing.name.trim(),
                                params: { [POLICY_TYPES[p.type].field]: param },
                                ...(p.type !== 'APPROVAL_THRESHOLD'
                                  ? { severity: editing.severity }
                                  : {}),
                                glAccountId: editing.scope || null,
                              },
                            });
                          }}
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
                    <View className="flex-row items-start justify-between gap-2">
                      <View className="min-w-0 flex-1">
                        <Text className="text-sm font-semibold text-slate-800">
                          {p.name}
                          {!p.active ? (
                            <Text className="font-normal text-slate-500"> (off)</Text>
                          ) : null}
                        </Text>
                        <Text className="mt-0.5 text-xs text-slate-500">
                          {summary(p)} ·{' '}
                          {p.glAccount
                            ? `${p.glAccount.code} ${p.glAccount.name}`
                            : 'All expenses'}{' '}
                          · v{p.version}
                        </Text>
                      </View>
                      {p.type !== 'APPROVAL_THRESHOLD' && (
                        <SeverityBadge severity={p.severity} />
                      )}
                    </View>
                    {canEdit && (
                      <View className="flex-row flex-wrap gap-2 pt-1">
                        <Chip
                          label="Edit"
                          active={false}
                          onPress={() =>
                            setEditing({
                              p,
                              name: p.name,
                              value:
                                POLICY_TYPES[p.type].unit === 'days'
                                  ? String(p.params.days)
                                  : toRupeesText(p.params[POLICY_TYPES[p.type].field]),
                              severity: p.severity,
                              scope: p.glAccountId ?? '',
                            })
                          }
                        />
                        <Chip
                          label={p.active ? 'Turn off' : 'Turn on'}
                          active={false}
                          onPress={() =>
                            update.mutate({ id: p.id, patch: { active: !p.active } })
                          }
                        />
                        <Chip
                          label="Delete"
                          active={false}
                          onPress={() =>
                            Alert.alert('Delete rule?', `“${p.name}” will no longer be applied to new expense checks.`, [
                              { text: 'Cancel', style: 'cancel' },
                              {
                                text: 'Delete',
                                style: 'destructive',
                                onPress: () => remove.mutate(p.id),
                              },
                            ])
                          }
                        />
                      </View>
                    )}
                  </View>
                )}
              </View>
            ))}
          </View>
        )}
      </Panel>

      {canEdit && (
        <>
          <Panel title="Add a rule" icon={Plus} tone="green">
            <View className="gap-3">
              <Notice error={create.error} />
              <Field
                label="Name"
                value={name}
                onChangeText={setName}
                placeholder="e.g. Meals limit"
                maxLength={120}
              />
              <View>
                <Text className="mb-1.5 text-xs font-medium text-slate-500">Rule type</Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 8 }}
                >
                  {(Object.keys(POLICY_TYPES) as PolicyType[]).map((k) => (
                    <Chip
                      key={k}
                      label={POLICY_TYPES[k].label}
                      active={type === k}
                      onPress={() => {
                        setType(k);
                        setValue('');
                      }}
                    />
                  ))}
                </ScrollView>
                <Text className="mt-1 text-xs text-slate-500">{meta.help}</Text>
              </View>

              <Field
                label={meta.valueLabel}
                value={value}
                keyboardType="decimal-pad"
                placeholder={meta.unit === 'days' ? 'days' : '0'}
                onChangeText={(t) =>
                  setValue(
                    meta.unit === 'days'
                      ? t.replace(/\D/g, '')
                      : formatAmountInput(t),
                  )
                }
              />

              {type !== 'APPROVAL_THRESHOLD' && (
                <View>
                  <Text className="mb-1.5 text-xs font-medium text-slate-500">
                    When broken
                  </Text>
                  <View className="flex-row flex-wrap gap-2">
                    {(Object.keys(SEVERITY_LABEL) as PolicySeverity[]).map((s) => (
                      <Chip
                        key={s}
                        label={SEVERITY_LABEL[s]}
                        active={severity === s}
                        onPress={() => setSeverity(s)}
                      />
                    ))}
                  </View>
                  <Text className="mt-1 text-xs text-slate-500">
                    {SEVERITY_HELP[severity]}
                  </Text>
                </View>
              )}

              <View>
                <Text className="mb-1.5 text-xs font-medium text-slate-500">
                  Applies to
                </Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 8 }}
                >
                  <Chip
                    label="All expenses"
                    active={!scope}
                    onPress={() => setScope('')}
                  />
                  {(accounts.data ?? []).map((a) => (
                    <Chip
                      key={a.id}
                      label={`${a.code} ${a.name}`}
                      active={scope === a.id}
                      onPress={() => setScope(a.id)}
                    />
                  ))}
                </ScrollView>
              </View>

              <Btn
                label={create.isPending ? 'Adding…' : 'Add rule'}
                disabled={create.isPending || name.trim().length < 2}
                onPress={() => {
                  const param = toParam(type, value);
                  if (param == null) {
                    setFormError('Enter a valid number.');
                    return;
                  }
                  setFormError(null);
                  create.mutate({ [meta.field]: param });
                }}
              />
            </View>
          </Panel>

          <Panel title="Test the rules" icon={FlaskConical} tone="amber">
            <View className="gap-3">
              <Text className="text-xs text-slate-500">
                Try a sample expense. Nothing is saved.
              </Text>
              <Field
                label="Sample amount (₹)"
                value={tAmount}
                keyboardType="decimal-pad"
                placeholder="0"
                onChangeText={(t) => setTAmount(formatAmountInput(t))}
              />
              <DateField
                label="Sample date"
                value={tDate}
                onChange={setTDate}
                maximumDate={new Date()}
              />
              <View>
                <Text className="mb-1.5 text-xs font-medium text-slate-500">
                  Sample account
                </Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 8 }}
                >
                  <Chip
                    label="No account"
                    active={!tAccount}
                    onPress={() => setTAccount('')}
                  />
                  {(accounts.data ?? []).map((a) => (
                    <Chip
                      key={a.id}
                      label={`${a.code} ${a.name}`}
                      active={tAccount === a.id}
                      onPress={() => setTAccount(a.id)}
                    />
                  ))}
                </ScrollView>
              </View>
              <View>
                <Text className="mb-1.5 text-xs font-medium text-slate-500">
                  Which rules
                </Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 8 }}
                >
                  <Chip
                    label="All active rules"
                    active={!tRule}
                    onPress={() => setTRule('')}
                  />
                  {rules.map((p) => (
                    <Chip
                      key={p.id}
                      label={`Only: ${p.name}`}
                      active={tRule === p.id}
                      onPress={() => setTRule(p.id)}
                    />
                  ))}
                </ScrollView>
              </View>
              <View className="flex-row items-center justify-between">
                <Text className="text-sm text-slate-700">
                  The expense has a supplier GSTIN
                </Text>
                <Switch
                  value={tGst}
                  onValueChange={setTGst}
                  trackColor={{ false: '#cbd5e1', true: colors.primary }}
                />
              </View>
              <Btn
                label={test.isPending ? 'Checking…' : 'Check sample expense'}
                variant="ghost"
                disabled={test.isPending}
                onPress={() => {
                  const paise = toPaise(tAmount);
                  if (paise == null) {
                    setFormError('Enter a sample amount.');
                    return;
                  }
                  setFormError(null);
                  test.mutate(paise);
                }}
              />
              <Notice error={test.error} />
              {result && (
                <View className="pt-1">
                  {result.violations.length === 0 ? (
                    <Text className="text-sm text-emerald-700">
                      No rule is broken.
                    </Text>
                  ) : (
                    <View className="gap-2">
                      {result.blocked && (
                        <Text className="text-sm font-semibold text-rose-700">
                          This expense could not be submitted.
                        </Text>
                      )}
                      <ViolationList items={result.violations} />
                    </View>
                  )}
                </View>
              )}
            </View>
          </Panel>
        </>
      )}
    </Screen>
  );
}
