import { useState } from 'react';
import { Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  History,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react-native';
import { api } from '../lib/api';
import {
  ACTION_LABEL,
  type AuditLogItem,
  type AuditLogPage,
  type AuditVerifyResult,
} from '../lib/types';
import { Badge } from '../CorpWidgets';
import {
  Btn,
  Chip,
  DateField,
  EmptyState,
  Field,
  Loading,
  Notice,
  Panel,
  Screen,
  cardShadow,
  useLiveRefetch,
  useMe,
} from '../ui';

const ENTITY_FILTERS = [
  { label: 'All', value: '' },
  { label: 'Expenses', value: 'Expense' },
  { label: 'Payouts', value: 'Reimbursement' },
  { label: 'Reports', value: 'Report' },
  { label: 'Policies', value: 'Policy' },
  { label: 'Accounts', value: 'GlAccount' },
  { label: 'Organisation', value: 'Organization' },
] as const;

function summarizePayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const entries = Object.entries(payload as Record<string, unknown>).filter(
    ([, v]) => v !== null && v !== undefined && v !== '',
  );
  if (entries.length === 0) return null;
  return entries
    .slice(0, 4)
    .map(([k, v]) => {
      const val =
        typeof v === 'object' ? JSON.stringify(v) : String(v);
      return `${k}: ${val.length > 40 ? `${val.slice(0, 37)}…` : val}`;
    })
    .join(' · ');
}

function ChainIntegrityCard({
  verify,
  loading,
  onRecheck,
}: {
  verify: AuditVerifyResult | undefined;
  loading: boolean;
  onRecheck: () => void;
}) {
  const ok = verify?.ok !== false;
  return (
    <Panel
      title={
        loading
          ? 'Checking audit hash chain…'
          : ok
            ? 'Tamper-evident chain verified'
            : 'Audit chain integrity alert'
      }
      icon={ok ? ShieldCheck : AlertTriangle}
      tone={ok ? 'green' : 'red'}
      action={
        <Btn
          label="Verify"
          variant="ghost"
          icon={RefreshCw}
          disabled={loading}
          onPress={onRecheck}
        />
      }
    >
      {verify ? (
        <Text className={`text-xs ${ok ? 'text-emerald-800' : 'text-rose-800'}`}>
          {ok
            ? `${verify.entriesChecked} hash-chained ${verify.entriesChecked === 1 ? 'entry' : 'entries'} checked in sequence with zero tampering.`
            : `${verify.problems.length} integrity ${verify.problems.length === 1 ? 'problem' : 'problems'} detected.`}
          {verify.entriesBeforeChainStarted > 0
            ? ` (${verify.entriesBeforeChainStarted} legacy entries pre-date the hash chain.)`
            : ''}
        </Text>
      ) : (
        <Text className="text-xs text-slate-500">
          Every state change is linked with SHA-256 to the previous entry of your organisation.
        </Text>
      )}
    </Panel>
  );
}

function AuditRow({ item, index }: { item: AuditLogItem; index: number }) {
  const summary = summarizePayload(item.after) ?? summarizePayload(item.before);
  const actorLabel = item.actor ? item.actor.name : 'System';

  return (
    <View
      className={`px-4 py-3.5 ${index > 0 ? 'border-t border-slate-100' : ''}`}
    >
      <View className="flex-row items-start justify-between gap-2">
        <View className="min-w-0 flex-1">
          <Text className="text-sm font-semibold text-slate-800">
            {ACTION_LABEL[item.action] ?? item.action}
          </Text>
          <Text className="mt-0.5 font-mono text-[11px] text-slate-400">
            {item.action} · {item.entityType} ({item.entityId.slice(-8)})
          </Text>
        </View>
        <View className="items-end gap-1">
          <Badge
            label={`#${item.seq}`}
            tone={item.hashed ? 'teal' : 'slate'}
          />
        </View>
      </View>

      {summary ? (
        <Text
          numberOfLines={2}
          className="mt-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-600"
        >
          {summary}
        </Text>
      ) : null}

      <Text className="mt-1.5 text-xs text-slate-500">
        {actorLabel} ·{' '}
        {new Date(item.createdAt).toLocaleString('en-IN', {
          dateStyle: 'medium',
          timeStyle: 'short',
        })}
      </Text>
    </View>
  );
}

export function AuditLogScreen() {
  const me = useMe();
  const live = useLiveRefetch();
  const isFinance = me.data?.organization?.role === 'FINANCE_ADMIN';

  const [entityType, setEntityType] = useState('');
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);

  const params = new URLSearchParams({ page: String(page), limit: '25' });
  if (entityType) params.set('entityType', entityType);
  if (action.trim()) params.set('action', action.trim());
  if (from) params.set('from', from);
  if (to) params.set('to', to);

  const listQ = useQuery({
    queryKey: ['audit', entityType, action.trim(), from, to, page],
    queryFn: () => api<AuditLogPage>('GET', `/corp/audit?${params.toString()}`),
    enabled: isFinance,
    refetchInterval: live,
  });

  const verifyQ = useQuery({
    queryKey: ['audit', 'verify'],
    queryFn: () => api<AuditVerifyResult>('GET', '/corp/audit/verify'),
    enabled: isFinance,
  });

  if (me.isLoading) {
    return (
      <Screen title="Audit Log">
        <Loading />
      </Screen>
    );
  }

  if (!isFinance) {
    return (
      <Screen title="Audit Log">
        <Panel>
          <Text className="text-sm text-slate-600">
            The organisation audit log is available to finance admins only.
          </Text>
        </Panel>
      </Screen>
    );
  }

  const items = listQ.data?.items ?? [];
  const total = listQ.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / 25));

  return (
    <Screen
      title="Audit Log"
      subtitle="Insert-only, hash-chained record of decisions, payouts, exports, and settings"
      onRefresh={() => {
        void listQ.refetch();
        void verifyQ.refetch();
      }}
      refreshing={listQ.isRefetching}
    >
      <Notice error={listQ.error ?? verifyQ.error} />

      <ChainIntegrityCard
        verify={verifyQ.data}
        loading={verifyQ.isFetching}
        onRecheck={() => void verifyQ.refetch()}
      />

      <View className="flex-row flex-wrap gap-2">
        {ENTITY_FILTERS.map((f) => (
          <Chip
            key={f.label}
            label={f.label}
            active={entityType === f.value}
            onPress={() => {
              setEntityType(f.value);
              setPage(1);
            }}
          />
        ))}
      </View>

      <Field
        value={action}
        onChangeText={(v) => {
          setAction(v);
          setPage(1);
        }}
        placeholder="Filter by action (e.g. reimbursed, exported, approved)…"
        autoCapitalize="none"
      />

      <View className="flex-row gap-2.5">
        <View className="flex-1">
          <DateField
            label="From (optional)"
            value={from}
            onChange={(v) => {
              setFrom(v);
              setPage(1);
            }}
            clearable
            maximumDate={new Date()}
          />
        </View>
        <View className="flex-1">
          <DateField
            label="To (optional)"
            value={to}
            onChange={(v) => {
              setTo(v);
              setPage(1);
            }}
            clearable
            maximumDate={new Date()}
          />
        </View>
      </View>

      {listQ.isLoading ? (
        <Loading />
      ) : items.length === 0 ? (
        <Panel>
          <EmptyState
            icon={History}
            title="No matching audit entries"
            text="Try clearing the action or date filters."
          />
        </Panel>
      ) : (
        <>
          <View
            className="overflow-hidden rounded-2xl border border-slate-200/70 bg-white"
            style={cardShadow}
          >
            {items.map((item, i) => (
              <AuditRow key={item.id} item={item} index={i} />
            ))}
          </View>

          <View className="flex-row items-center justify-between pt-1">
            <Btn
              label="Previous"
              variant="ghost"
              disabled={page <= 1 || listQ.isFetching}
              onPress={() => setPage((p) => Math.max(1, p - 1))}
            />
            <Text className="text-xs text-slate-500">
              Page {page} of {totalPages} ({total} total)
            </Text>
            <Btn
              label="Next"
              variant="ghost"
              disabled={page >= totalPages || listQ.isFetching}
              onPress={() => setPage((p) => p + 1)}
            />
          </View>
        </>
      )}
    </Screen>
  );
}
