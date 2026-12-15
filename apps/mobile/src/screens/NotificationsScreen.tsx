import { useCallback } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Bell, ChevronRight } from 'lucide-react-native';
import { api } from '../lib/api';
import { Btn, EmptyState, Loading, Notice, PageHeader, Screen, colors, useLiveRefetch } from '../ui';

type NotificationItem = {
  id: string;
  title: string;
  body: string;
  expenseId: string | null;
  readAt: string | null;
  createdAt: string;
};

export type NotificationPage = {
  items: NotificationItem[];
  unreadCount: number;
  hasMore: boolean;
};

export function NotificationsScreen() {
  const nav = useNavigation<any>();
  const client = useQueryClient();
  const inbox = useInfiniteQuery({
    queryKey: ['notifications', 'inbox'],
    queryFn: ({ pageParam }) => api<NotificationPage>('GET', `/corp/notifications?page=${pageParam}`),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => last.hasMore ? pages.length + 1 : undefined,
    refetchInterval: useLiveRefetch(),
  });
  const { refetch } = inbox;
  useFocusEffect(useCallback(() => { void refetch(); }, [refetch]));

  const markRead = useMutation({
    mutationFn: (id?: string) => api('POST', id
      ? `/corp/notifications/${encodeURIComponent(id)}/read`
      : '/corp/notifications/read-all'),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['notifications'] }); },
  });
  const items = inbox.data?.pages.flatMap((page) => page.items) ?? [];
  const unread = inbox.data?.pages[0]?.unreadCount ?? 0;

  return (
    <Screen onRefresh={() => void refetch()} refreshing={inbox.isRefetching}>
      <PageHeader title="Notifications" subtitle={inbox.data ? `${unread} unread` : undefined} action={unread > 0 ? (
        <Btn label="Mark all read" variant="ghost" onPress={() => markRead.mutate(undefined)} disabled={markRead.isPending} />
      ) : undefined} />
      {inbox.isPending && <Loading />}
      <Notice error={inbox.error} onRetry={() => void refetch()} retrying={inbox.isFetching} />
      {markRead.error && <Notice error={markRead.error} />}
      {inbox.isSuccess && !items.length && <EmptyState icon={Bell} title="No notifications yet" />}
      {items.map((item) => (
        <Pressable
          key={item.id}
          accessibilityRole="button"
          accessibilityLabel={`${item.readAt ? '' : 'Unread. '}${item.title}. ${item.body}`}
          disabled={!item.expenseId && (!!item.readAt || markRead.isPending)}
          onPress={() => {
            if (!item.readAt) markRead.mutate(item.id);
            if (item.expenseId) nav.navigate('ExpenseDetail', { id: item.expenseId });
          }}
          className={`flex-row items-center gap-3 rounded-2xl border border-slate-200 p-4 ${item.readAt ? 'bg-white' : 'bg-indigo-50'}`}
        >
          <View className="min-w-0 flex-1 gap-1">
            <Text className="font-semibold text-slate-900">{item.title}</Text>
            <Text className="text-sm text-slate-700">{item.body}</Text>
            <Text className="text-xs text-slate-500">{new Date(item.createdAt).toLocaleString()}</Text>
          </View>
          {item.expenseId && <ChevronRight size={18} color={colors.muted} />}
        </Pressable>
      ))}
      {inbox.hasNextPage && (
        <Btn label="Load more" variant="ghost" onPress={() => void inbox.fetchNextPage()} disabled={inbox.isFetching} />
      )}
    </Screen>
  );
}
