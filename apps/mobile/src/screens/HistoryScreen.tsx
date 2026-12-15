import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import {
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Plus,
  Receipt,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react-native';
import { api } from '../lib/api';
import { dayLabel, inr } from '../lib/format';
import {
  STATUS_LABEL,
  type ExpensePage,
  type ExpenseStatus,
} from '../lib/types';
import { StatusBadge } from '../CorpWidgets';
import {
  Btn,
  Chip,
  EmptyState,
  Loading,
  Notice,
  Panel,
  Screen,
  cardShadow,
  colors,
  useLiveRefetch,
  useMe,
} from '../ui';

const LIMIT = 20;

export function HistoryScreen() {
  const nav = useNavigation<any>();
  const me = useMe();
  const live = useLiveRefetch();
  const role = me.data?.organization?.role;
  const memberId = me.data?.organization?.memberId;
  const showTeam = role === 'MANAGER' || role === 'FINANCE_ADMIN';
  const isManager = role === 'MANAGER';
  const compactList = showTeam || role === 'EMPLOYEE';

  const [status, setStatus] = useState<'' | ExpenseStatus>('');
  const [scope, setScope] = useState<'all' | 'mine'>('all');
  const [searchText, setSearchText] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [showStatusFilters, setShowStatusFilters] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(searchText.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchText]);

  const qs = new URLSearchParams({
    page: String(page),
    limit: String(LIMIT),
    scope,
  });
  if (status) qs.set('status', status);
  if (q) qs.set('q', q);

  const list = useQuery({
    queryKey: ['expenses', page, status, scope, q],
    queryFn: () => api<ExpensePage>('GET', `/corp/expenses?${qs}`),
    refetchInterval: live,
  });

  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / LIMIT));

  return (
    <Screen
      title="Expenses"
      subtitle={showTeam ? undefined : 'Your expenses'}
      onRefresh={() => list.refetch()}
      refreshing={list.isRefetching}
    >
      <View className="flex-row gap-3">
        <View className="flex-1">
          <Btn
            label="Scan receipt"
            variant="ghost"
            icon={Camera}
            onPress={() => nav.navigate('ScanReceipt')}
          />
        </View>
        <View className="flex-1">
          <Btn
            label="Add expense"
            icon={Plus}
            onPress={() => nav.navigate('ExpenseForm')}
          />
        </View>
      </View>

      <Panel>
        {showTeam && (
          <View className="mb-3 flex-row gap-1 rounded-xl bg-slate-100 p-1">
            {(['all', 'mine'] as const).map((value) => (
              <Pressable
                key={value}
                accessibilityRole="button"
                accessibilityState={{ selected: scope === value }}
                onPress={() => {
                  setScope(value);
                  setPage(1);
                }}
                className={`min-h-11 flex-1 items-center justify-center rounded-lg px-2 py-2 ${scope === value ? 'bg-white' : ''}`}
              >
                <Text
                  className={`text-center text-sm font-semibold ${scope === value ? 'text-primary-700' : 'text-slate-600'}`}
                >
                  {value === 'mine'
                    ? 'My expenses'
                    : isManager
                      ? 'Team & me'
                      : 'Organisation'}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
        <View className="mb-3 flex-row items-center rounded-xl border border-slate-200 bg-slate-50 px-3.5">
          <Search size={16} color={colors.faint} />
          <TextInput
            className="flex-1 px-2.5 py-3 text-sm text-slate-900"
            placeholder={
              compactList
                ? 'Search expenses'
                : 'Search merchant, purpose or invoice…'
            }
            placeholderTextColor={colors.faint}
            accessibilityLabel="Search expenses"
            value={searchText}
            onChangeText={setSearchText}
            returnKeyType="search"
          />
          {compactList && searchText.length > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => setSearchText('')}
              hitSlop={10}
            >
              <X size={17} color={colors.muted} />
            </Pressable>
          )}
        </View>

        {compactList && (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showStatusFilters }}
            onPress={() => setShowStatusFilters(!showStatusFilters)}
            className="flex-row items-center gap-2 border-t border-slate-100 pt-3"
          >
            <SlidersHorizontal size={16} color={colors.muted} />
            <Text className="flex-1 text-sm font-medium text-slate-700">
              Status filter
            </Text>
            <Text className="text-xs text-slate-500">
              {status ? STATUS_LABEL[status] : 'All statuses'}
            </Text>
            {showTeam &&
              (showStatusFilters ? (
                <ChevronDown size={16} color={colors.muted} />
              ) : (
                <ChevronRight size={16} color={colors.muted} />
              ))}
          </Pressable>
        )}
        {(!compactList || showStatusFilters) && (
          <>
            {!compactList && (
              <Text className="mb-1.5 text-xs font-medium text-slate-500">
                Status
              </Text>
            )}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{
                gap: 8,
                paddingTop: compactList ? 10 : 0,
              }}
            >
              <Chip
                label="All statuses"
                active={status === ''}
                onPress={() => {
                  setStatus('');
                  setPage(1);
                  setShowStatusFilters(false);
                }}
              />
              {(Object.keys(STATUS_LABEL) as ExpenseStatus[]).map((s) => (
                <Chip
                  key={s}
                  label={STATUS_LABEL[s]}
                  active={status === s}
                  onPress={() => {
                    setStatus(s);
                    setPage(1);
                    setShowStatusFilters(false);
                  }}
                />
              ))}
            </ScrollView>
          </>
        )}
      </Panel>

      <Notice
        error={list.error}
        onRetry={() => void list.refetch()}
        retrying={list.isFetching}
      />

      {list.isLoading ? (
        <Loading />
      ) : list.isError && !list.data ? null : items.length === 0 ? (
        <Panel>
          <EmptyState
            icon={Receipt}
            title={q || status ? 'No expenses match' : 'No expenses yet'}
            text={
              q || status
                ? 'Try a different search or status filter.'
                : 'Add or scan your first business expense.'
            }
            action={
              showTeam && (q || status) ? (
                <Btn
                  label="Clear filters"
                  variant="ghost"
                  onPress={() => {
                    setSearchText('');
                    setQ('');
                    setStatus('');
                    setPage(1);
                    setShowStatusFilters(false);
                  }}
                />
              ) : !q && !status ? (
                <Btn
                  label="Add expense"
                  icon={Plus}
                  onPress={() => nav.navigate('ExpenseForm')}
                />
              ) : undefined
            }
          />
        </Panel>
      ) : (
        <View
          className="overflow-hidden rounded-2xl border border-slate-200/70 bg-white"
          style={cardShadow}
        >
          {compactList && (
            <View className="border-b border-slate-100 px-4 py-3">
              <Text className="text-sm font-semibold text-slate-800">
                {total} {total === 1 ? 'expense' : 'expenses'}
              </Text>
            </View>
          )}
          {items.map((e, i) => (
            <Pressable
              key={e.id}
              onPress={() =>
                e.status === 'NEEDS_CONFIRMATION' && e.submitter.id === memberId
                  ? nav.navigate('ConfirmExpense', { id: e.id })
                  : nav.navigate('ExpenseDetail', { id: e.id })
              }
              accessibilityRole="button"
              className={`flex-row items-center gap-3 px-4 py-3.5 active:bg-slate-50 ${
                i > 0 ? 'border-t border-slate-100' : ''
              }`}
            >
              <View className="min-w-0 flex-1">
                <Text
                  numberOfLines={1}
                  className="text-sm font-semibold text-slate-800"
                >
                  {e.merchant}
                </Text>
                <Text
                  numberOfLines={1}
                  className="mt-0.5 text-xs text-slate-500"
                >
                  {showTeam
                    ? `${e.submitter.id === memberId ? 'You' : e.submitter.name} · ${dayLabel(e.expenseDate)}`
                    : compactList
                      ? dayLabel(e.expenseDate)
                      : `${dayLabel(e.expenseDate)} · ${e.businessPurpose}${e.submitter.id !== memberId ? ` · ${e.submitter.name}` : ''}`}
                </Text>
                <View className="mt-1.5">
                  <StatusBadge status={e.status} />
                </View>
              </View>
              <View className="items-end">
                <Text className="text-sm font-bold text-slate-900">
                  {inr(e.amountMinor)}
                </Text>
                <ChevronRight size={16} color={colors.chevron} />
              </View>
            </Pressable>
          ))}

          {pages > 1 && (
            <View className="flex-row items-center justify-between border-t border-slate-100 px-4 py-3">
              <Text className="text-xs text-slate-500">
                Page {page} of {pages} · {total} expenses
              </Text>
              <View className="flex-row items-center gap-2">
                <Pressable
                  disabled={page <= 1}
                  onPress={() => setPage((p) => Math.max(1, p - 1))}
                  className={`flex-row items-center rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 ${
                    page <= 1 ? 'opacity-40' : ''
                  }`}
                >
                  <ChevronLeft size={14} color={colors.text2} />
                  <Text className="text-xs font-semibold text-slate-700">
                    Prev
                  </Text>
                </Pressable>
                <Pressable
                  disabled={page >= pages}
                  onPress={() => setPage((p) => Math.min(pages, p + 1))}
                  className={`flex-row items-center rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 ${
                    page >= pages ? 'opacity-40' : ''
                  }`}
                >
                  <Text className="text-xs font-semibold text-slate-700">
                    Next
                  </Text>
                  <ChevronRight size={14} color={colors.text2} />
                </Pressable>
              </View>
            </View>
          )}
        </View>
      )}
    </Screen>
  );
}
