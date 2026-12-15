import { useCallback } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  Bell,
  Building2,
  Camera,
  CheckSquare,
  ChevronRight,
  Plus,
  Receipt,
  Sparkles,
} from 'lucide-react-native';
import { api } from '../lib/api';
import { approvalQueueOptions } from '../lib/approvalQueue';
import { dayLabel, inr } from '../lib/format';
import {
  ROLE_LABEL,
  type AiAccuracy,
  type ExpensePage,
  type OrgProfile,
} from '../lib/types';
import { StatusBadge } from '../CorpWidgets';
import type { NotificationPage } from './NotificationsScreen';
import {
  Btn,
  EmptyState,
  IconTile,
  Loading,
  Notice,
  PageHeader,
  Panel,
  Screen,
  colors,
  useLiveRefetch,
  useMe,
} from '../ui';

const FIELD_LABEL: Record<string, string> = {
  merchant: 'Merchant',
  expenseDate: 'Date',
  amountMinor: 'Amount',
  supplierGstin: 'GSTIN',
};

function AiAccuracyPanel() {
  const q = useQuery({
    queryKey: ['ai-accuracy'],
    queryFn: () => api<AiAccuracy>('GET', '/corp/ai/accuracy'),
  });
  if (!q.data || q.data.confirmed === 0) return null;
  const a = q.data;
  return (
    <Panel title="How accurate is the AI?" icon={Sparkles} tone="purple">
      <Text className="mb-3 text-xs text-slate-500">
        From {a.confirmed} receipt{a.confirmed === 1 ? '' : 's'} that employees confirmed. {a.untouched} needed no correction.
      </Text>
      <View className="gap-2">
        {Object.entries(FIELD_LABEL).map(([k, label]) => (
          <View key={k} className="flex-row items-center justify-between">
            <Text className="text-sm text-slate-500">{label} correct</Text>
            <Text className="text-sm font-semibold text-slate-800">
              {a.perField[k]?.pct == null ? 'not read yet' : `${a.perField[k].pct}%`}
            </Text>
          </View>
        ))}
        <View className="flex-row items-center justify-between">
          <Text className="text-sm text-slate-500">Account suggestion accepted</Text>
          <Text className="text-sm font-semibold text-slate-800">
            {a.account.pct == null ? 'none suggested' : `${a.account.pct}%`}
          </Text>
        </View>
      </View>
    </Panel>
  );
}

export function DashboardScreen() {
  const nav = useNavigation<any>();
  const me = useMe();
  const live = useLiveRefetch();
  const m = me.data?.organization;
  const hasOrganization = !!m;
  const isApprover = m?.role === 'MANAGER' || m?.role === 'FINANCE_ADMIN';
  const isFinance = m?.role === 'FINANCE_ADMIN';

  const org = useQuery({
    queryKey: ['organization'],
    queryFn: () => api<OrgProfile>('GET', '/corp/organization'),
    refetchInterval: live,
  });

  const recent = useQuery({
    queryKey: ['expenses', isFinance ? 'recent-approved' : 'recent-mine'],
    queryFn: () => api<ExpensePage>('GET', isFinance
      ? '/corp/expenses?scope=all&status=APPROVED&limit=5'
      : '/corp/expenses?scope=mine&limit=5'),
    refetchInterval: live,
  });

  const unconfirmed = useQuery({
    queryKey: ['expenses', 'unconfirmed'],
    queryFn: () => api<ExpensePage>('GET', '/corp/expenses?scope=mine&status=NEEDS_CONFIRMATION&limit=5'),
    refetchInterval: live,
  });

  const approvals = useQuery({
    ...approvalQueueOptions('pending'),
    enabled: isApprover,
    refetchInterval: live,
  });

  // Refetch once each time the screen gains focus. Depend only on the (stable) refetch functions: the query result
  // objects change on every fetch, and depending on them made this effect re-run after each refetch, in an endless loop.
  const { refetch: refetchOrg } = org;
  const { refetch: refetchRecent } = recent;
  const { refetch: refetchUnconfirmed } = unconfirmed;
  const { refetch: refetchApprovals } = approvals;
  const { data: notificationPage, refetch: refetchNotifications } = useQuery({
    queryKey: ['notifications', 'badge'],
    queryFn: () => api<NotificationPage>('GET', '/corp/notifications?limit=1'),
    refetchInterval: live,
    enabled: hasOrganization,
  });
  const unread = notificationPage?.unreadCount ?? 0;
  useFocusEffect(
    useCallback(() => {
      void refetchOrg();
      void refetchRecent();
      void refetchUnconfirmed();
      if (isApprover) void refetchApprovals();
      if (hasOrganization) void refetchNotifications();
    }, [hasOrganization, isApprover, refetchOrg, refetchRecent, refetchUnconfirmed, refetchApprovals, refetchNotifications]),
  );

  const waitingToConfirm = unconfirmed.data?.items ?? [];
  const waitingApprovals = approvals.data?.total ?? 0;

  return (
    <Screen
      onRefresh={() => {
        void org.refetch();
        void recent.refetch();
        void unconfirmed.refetch();
        if (isApprover) void approvals.refetch();
        if (m) void refetchNotifications();
      }}
      refreshing={org.isRefetching || recent.isRefetching || (isApprover && approvals.isRefetching)}
    >
      <PageHeader
        title={`Hello, ${me.data?.user.name ?? ''}`}
        action={m ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Notifications, ${unread} unread`}
            className="relative h-12 w-12 items-center justify-center rounded-full border border-slate-200 bg-white"
            onPress={() => nav.navigate('Notifications')}
          >
            <Bell size={22} color={colors.muted} />
            {unread > 0 && (
              <Text className="absolute -right-1 -top-1 rounded-full bg-indigo-700 px-1.5 text-xs font-bold text-white">
                {unread > 99 ? '99+' : unread}
              </Text>
            )}
          </Pressable>
        ) : undefined}
        subtitle={m ? `${ROLE_LABEL[m.role]} · ${m.name}` : undefined}
      />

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

      <Notice error={org.error} onRetry={() => void org.refetch()} retrying={org.isFetching} />
      <Notice error={recent.error} onRetry={() => void recent.refetch()} retrying={recent.isFetching} />

      {waitingToConfirm.length > 0 && (
        <View className="rounded-2xl border border-amber-300 bg-amber-50 p-3.5">
          <View className="flex-row items-start gap-3">
            <View className="h-9 w-9 items-center justify-center rounded-xl bg-amber-100">
              <AlertTriangle size={18} color={colors.warn} />
            </View>
            <View className="min-w-0 flex-1">
              <Text className="text-sm font-semibold text-amber-900">
                {waitingToConfirm.length === 1
                  ? '1 scanned expense needs your confirmation'
                  : `${waitingToConfirm.length} scanned expenses need your confirmation`}
              </Text>
              <Text className="mt-0.5 text-xs text-amber-800">
                Review the AI-extracted fields before sending for approval.
              </Text>
              <Pressable
                onPress={() =>
                  nav.navigate('ConfirmExpense', { id: waitingToConfirm[0].id })
                }
                accessibilityRole="button"
                className="mt-2 self-start rounded-lg bg-amber-600 px-3 py-1.5"
              >
                <Text className="text-xs font-semibold text-white">
                  Review & confirm now
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      )}

      {isApprover && (
        <Panel
          title={approvals.data ? `Waiting for your decision (${waitingApprovals})` : 'Waiting for your decision'}
          tone="green"
          icon={CheckSquare}
          action={
            <Pressable accessibilityRole="button" onPress={() => nav.navigate('Approvals')} hitSlop={8}>
              <Text className="text-sm font-medium text-primary-600">View all</Text>
            </Pressable>
          }
        >
          <Notice error={approvals.error} onRetry={() => void refetchApprovals()} retrying={approvals.isFetching} />
          {approvals.isLoading && <Loading />}
          {approvals.data?.items.length === 0 && <Text className="text-sm text-slate-500">No expenses are waiting for your decision.</Text>}
          {approvals.data?.items.slice(0, 3).map((expense) => (
            <Pressable
              key={expense.id}
              accessibilityRole="button"
              onPress={() => nav.navigate('ExpenseDetail', { id: expense.id })}
              className="flex-row items-center gap-3 border-t border-slate-100 py-3 active:bg-slate-50"
            >
              <View className="min-w-0 flex-1">
                <Text numberOfLines={1} className="text-sm font-semibold text-slate-800">{expense.merchant}</Text>
                <Text numberOfLines={1} className="text-xs text-slate-500">{expense.submitter.name}</Text>
              </View>
              <Text className="text-sm font-semibold text-slate-900">{inr(expense.amountMinor)}</Text>
              <ChevronRight size={16} color={colors.chevron} />
            </Pressable>
          ))}
        </Panel>
      )}

      {org.isLoading ? (
        <Loading />
      ) : org.data ? (
        <Panel title="Your organisation" icon={Building2} tone="blue">
          <View className="gap-2">
            <View className="flex-row justify-between">
              <Text className="text-sm text-slate-500">Name</Text>
              <Text className="text-sm font-semibold text-slate-800">{org.data.name}</Text>
            </View>
            {org.data.legalName ? (
              <View className="flex-row justify-between">
                <Text className="text-sm text-slate-500">Legal name</Text>
                <Text className="text-sm text-slate-800">{org.data.legalName}</Text>
              </View>
            ) : null}
            {org.data.gstin ? (
              <View className="flex-row justify-between">
                <Text className="text-sm text-slate-500">GSTIN</Text>
                <Text className="font-mono text-sm text-slate-800">{org.data.gstin}</Text>
              </View>
            ) : null}
            <View className="flex-row justify-between">
              <Text className="text-sm text-slate-500">Currency</Text>
              <Text className="text-sm text-slate-800">{org.data.defaultCurrency}</Text>
            </View>
          </View>
        </Panel>
      ) : null}

      <Panel
        title={isFinance ? `Approved expenses (${recent.data?.total ?? 0})` : 'Your recent expenses'}
        icon={Receipt}
        tone="purple"
        action={
          (recent.data?.items.length ?? 0) > 0 ? (
            <Pressable
              onPress={() => nav.navigate('Tabs', { screen: 'History' })}
              hitSlop={8}
              accessibilityRole="button"
            >
              <Text className="text-sm font-medium text-primary-600">View all</Text>
            </Pressable>
          ) : undefined
        }
      >
        {recent.isLoading ? (
          <Loading />
        ) : recent.isError && !recent.data ? null : (recent.data?.items.length ?? 0) === 0 ? (
          <EmptyState
            icon={Receipt}
            title={isFinance ? 'No approved expenses yet' : 'No expenses yet'}
            text={isFinance ? 'Approved expenses appear here.' : 'Scan a receipt or add your first business expense.'}
            action={isFinance ? undefined :
              <Btn
                label="Scan a receipt"
                icon={Camera}
                onPress={() => nav.navigate('ScanReceipt')}
              />
            }
          />
        ) : (
          <View>
            {recent.data!.items.map((e, i) => (
              <Pressable
                key={e.id}
                onPress={() =>
                  e.status === 'NEEDS_CONFIRMATION'
                    ? nav.navigate('ConfirmExpense', { id: e.id })
                    : nav.navigate('ExpenseDetail', { id: e.id })
                }
                accessibilityRole="button"
                className={`flex-row items-center gap-3 py-3 active:bg-slate-50 ${
                  i > 0 ? 'border-t border-slate-100' : ''
                }`}
              >
                <IconTile icon={Receipt} tone="purple" size="sm" />
                <View className="min-w-0 flex-1">
                  <Text numberOfLines={1} className="text-sm font-semibold text-slate-800">
                    {e.merchant}
                  </Text>
                  <Text numberOfLines={1} className="text-xs text-slate-500">
                    {dayLabel(e.expenseDate)} · {e.businessPurpose}
                  </Text>
                  <View className="mt-1">
                    <StatusBadge status={e.status} />
                  </View>
                </View>
                <View className="items-end">
                  <Text className="text-sm font-bold text-slate-900">{inr(e.amountMinor)}</Text>
                  <ChevronRight size={16} color={colors.chevron} />
                </View>
              </Pressable>
            ))}
          </View>
        )}
      </Panel>

      {m?.role === 'FINANCE_ADMIN' && <AiAccuracyPanel />}

      <Text className="text-xs text-slate-500">
        Expenses you submit are reviewed by your manager, or by the finance team when you have none.
      </Text>
    </Screen>
  );
}
