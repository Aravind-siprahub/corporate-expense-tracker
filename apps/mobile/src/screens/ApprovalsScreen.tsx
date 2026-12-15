import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ChevronRight, Inbox } from 'lucide-react-native';
import { approvalQueueOptions } from '../lib/approvalQueue';
import { dayLabel, inr } from '../lib/format';
import {
  SEVERITY_LABEL,
} from '../lib/types';
import { Badge, SeverityBadge } from '../CorpWidgets';
import {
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
  type Tone,
} from '../ui';

const DECISION_LABEL = {
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  NEEDS_CLARIFICATION: 'Question asked',
} as const;

const DECISION_TONE: Record<keyof typeof DECISION_LABEL, Tone> = {
  APPROVED: 'green',
  REJECTED: 'red',
  NEEDS_CLARIFICATION: 'amber',
};

function age(iso: string | null): string {
  if (!iso) return '';
  const hours = Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000);
  if (hours < 1) return 'just now';
  if (hours < 24) return `${hours}h waiting`;
  return `${Math.floor(hours / 24)}d waiting`;
}

export function ApprovalsScreen() {
  const nav = useNavigation<any>();
  const me = useMe();
  const live = useLiveRefetch();
  const role = me.data?.organization?.role;
  const canReview = role === 'MANAGER' || role === 'FINANCE_ADMIN';
  const [view, setView] = useState<'pending' | 'decided'>('pending');

  const q = useQuery({
    ...approvalQueueOptions(view),
    enabled: canReview,
    refetchInterval: live,
  });
  const { refetch } = q;
  useFocusEffect(useCallback(() => {
    if (canReview) void refetch();
  }, [canReview, refetch]));

  if (me.isLoading) {
    return (
      <Screen title="Approvals">
        <Loading />
      </Screen>
    );
  }

  if (!canReview) {
    return (
      <Screen title="Approvals">
        <Panel>
          <Text className="text-sm text-slate-600">
            Approvals are available to managers and finance admins.
          </Text>
        </Panel>
      </Screen>
    );
  }

  const items = q.data?.items ?? [];

  return (
    <Screen
      title="Approvals"
      subtitle="Expenses waiting for your decision"
      onRefresh={() => q.refetch()}
      refreshing={q.isRefetching}
    >
      <View className="flex-row gap-2">
        <Chip
          label={`Waiting for me${view === 'pending' && q.data ? ` (${q.data.total})` : ''}`}
          active={view === 'pending'}
          onPress={() => setView('pending')}
        />
        <Chip
          label="Decided by me"
          active={view === 'decided'}
          onPress={() => setView('decided')}
        />
      </View>

      <Notice error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />

      {q.isLoading ? (
        <Loading />
      ) : q.isError && !q.data ? null : items.length === 0 ? (
        <Panel>
          <EmptyState
            icon={view === 'pending' ? CheckCircle2 : Inbox}
            title={
              view === 'pending'
                ? 'Nothing is waiting for you'
                : 'You have not decided anything yet'
            }
            text={
              view === 'pending'
                ? 'New expenses that need your decision appear here.'
                : undefined
            }
          />
        </Panel>
      ) : (
        <View
          className="overflow-hidden rounded-2xl border border-slate-200/70 bg-white"
          style={cardShadow}
        >
          {items.map((e, i) => (
            <Pressable
              key={`${e.id}-${i}`}
              onPress={() => nav.navigate('ExpenseDetail', { id: e.id })}
              accessibilityRole="button"
              className={`flex-row items-center gap-3 px-4 py-3.5 active:bg-slate-50 ${
                i > 0 ? 'border-t border-slate-100' : ''
              }`}
            >
              <View className="min-w-0 flex-1">
                <Text numberOfLines={1} className="text-sm font-semibold text-slate-800">
                  {e.merchant}{' '}
                  <Text className="font-normal text-slate-500">· {e.submitter.name}</Text>
                </Text>
                <Text numberOfLines={1} className="mt-0.5 text-xs text-slate-500">
                  {dayLabel(e.expenseDate)} · {e.businessPurpose}
                  {view === 'pending' && e.submittedAt ? ` · ${age(e.submittedAt)}` : ''}
                </Text>
                {view === 'decided' && e.comment ? (
                  <Text numberOfLines={1} className="mt-0.5 text-xs text-slate-500">
                    “{e.comment}”
                  </Text>
                ) : null}
                <View className="mt-1.5 flex-row flex-wrap gap-1.5">
                  {view === 'pending' && e.overdue && <Badge label="Overdue" tone="amber" />}
                  {e.flag && view === 'pending' && (
                    <SeverityBadge
                      severity={e.flag}
                      label={e.flag === 'WARN' ? 'Rule warning' : SEVERITY_LABEL[e.flag]}
                    />
                  )}
                  {view === 'decided' && e.decision && (
                    <Badge
                      label={DECISION_LABEL[e.decision]}
                      tone={DECISION_TONE[e.decision]}
                    />
                  )}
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
        </View>
      )}
    </Screen>
  );
}
