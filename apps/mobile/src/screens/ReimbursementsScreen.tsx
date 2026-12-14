import { useState } from 'react';
import { Modal, Pressable, Share, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Banknote,
  CheckCircle2,
  ChevronRight,
  Download,
  Inbox,
  Wallet,
  X,
} from 'lucide-react-native';
import { api, apiText } from '../lib/api';
import { dayLabel, inr, toISODate } from '../lib/format';
import {
  PAYMENT_LABEL,
  type ReimbursementItem,
  type ReimbursementPage,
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
  StatCard,
  cardShadow,
  colors,
  useLiveRefetch,
  useMe,
} from '../ui';

function MarkReimbursedModal({
  item,
  onClose,
  onSaved,
}: {
  item: ReimbursementItem;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [reimbursedAt, setReimbursedAt] = useState(() => toISODate(new Date()));
  const [reference, setReference] = useState('');

  const mark = useMutation({
    mutationFn: () =>
      api('POST', `/corp/reimbursements/${item.expenseId}/mark`, {
        reimbursedAt,
        reference: reference.trim(),
      }),
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View className="flex-1 justify-center bg-slate-900/45 p-4">
        <View
          className="gap-4 rounded-2xl border border-slate-200 bg-white p-5"
          style={cardShadow}
        >
          <View className="flex-row items-start justify-between gap-3">
            <View className="flex-1">
              <Text className="text-lg font-bold text-slate-900">
                Mark reimbursed
              </Text>
              <Text className="mt-0.5 text-xs text-slate-500">
                {item.merchant} · {item.submitter.name} ·{' '}
                <Text className="font-semibold text-slate-700">
                  {inr(item.amountMinor)}
                </Text>
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close"
              onPress={onClose}
              className="rounded-lg p-1.5 active:bg-slate-100"
            >
              <X size={18} color={colors.muted} />
            </Pressable>
          </View>

          <Notice error={mark.error} />

          <DateField
            label="Reimbursement date"
            value={reimbursedAt}
            onChange={setReimbursedAt}
            maximumDate={new Date()}
          />

          <Field
            label="Payment / UTR reference"
            value={reference}
            onChangeText={setReference}
            placeholder="e.g. UTR402918374650 or NEFT-2026-12"
            maxLength={120}
            autoCapitalize="characters"
          />

          <Text className="text-xs text-slate-500">
            Recorded in the audit trail and sent to {item.submitter.name}.
          </Text>

          <View className="flex-row gap-2.5 pt-1">
            <View className="flex-1">
              <Btn
                label="Cancel"
                variant="ghost"
                disabled={mark.isPending}
                onPress={onClose}
              />
            </View>
            <View className="flex-1">
              <Btn
                label={mark.isPending ? 'Saving…' : 'Confirm payout'}
                icon={CheckCircle2}
                disabled={mark.isPending || reference.trim().length < 2 || !reimbursedAt}
                onPress={() => mark.mutate()}
              />
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export function ReimbursementsScreen() {
  const nav = useNavigation<any>();
  const me = useMe();
  const qc = useQueryClient();
  const live = useLiveRefetch();
  const role = me.data?.organization?.role;
  const isFinance = role === 'FINANCE_ADMIN';

  const [status, setStatus] = useState<'pending' | 'reimbursed'>('pending');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<ReimbursementItem | null>(null);
  const [exportError, setExportError] = useState<unknown>(null);
  const [exporting, setExporting] = useState(false);

  const queryPath = `/corp/reimbursements?status=${status}&limit=50${
    search.trim() ? `&q=${encodeURIComponent(search.trim())}` : ''
  }`;

  const q = useQuery({
    queryKey: ['reimbursements', status, search.trim()],
    queryFn: () => api<ReimbursementPage>('GET', queryPath),
    refetchInterval: live,
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['reimbursements'] });
    void qc.invalidateQueries({ queryKey: ['expenses'] });
    void qc.invalidateQueries({ queryKey: ['expense'] });
  };

  const exportCsv = async () => {
    setExportError(null);
    setExporting(true);
    try {
      const csv = await apiText(`/corp/reimbursements/export?status=${status}`);
      await Share.share({
        title: `reimbursements-${status}.csv`,
        message: csv,
      });
    } catch (err) {
      setExportError(err);
    } finally {
      setExporting(false);
    }
  };

  const items = q.data?.items ?? [];
  const totalCount = q.data?.total ?? 0;
  const totalAmountMinor = q.data?.totalAmountMinor ?? 0;

  const subtitle = isFinance
    ? 'Record bank/UTR payouts for approved expenses and export payroll reports'
    : role === 'MANAGER'
      ? 'Track payout status for your approved expenses and your team’s'
      : 'Track payout status and bank references for your approved expenses';

  return (
    <Screen
      title="Reimbursements"
      subtitle={subtitle}
      onRefresh={() => q.refetch()}
      refreshing={q.isRefetching}
      action={
        isFinance ? (
          <Btn
            label={exporting ? 'Exporting…' : 'Export CSV'}
            variant="ghost"
            icon={Download}
            disabled={exporting}
            onPress={() => void exportCsv()}
          />
        ) : undefined
      }
    >
      <Notice error={q.error ?? exportError} />

      <StatCard
        label={status === 'pending' ? 'Awaiting reimbursement' : 'Reimbursed total'}
        value={inr(totalAmountMinor)}
        tone={status === 'pending' ? 'amber' : 'green'}
        icon={status === 'pending' ? Wallet : Banknote}
        hint={`${totalCount} approved ${totalCount === 1 ? 'expense' : 'expenses'}`}
      />

      <View className="flex-row gap-2">
        <Chip
          label={`Awaiting payout${status === 'pending' && q.data ? ` (${q.data.total})` : ''}`}
          active={status === 'pending'}
          onPress={() => setStatus('pending')}
        />
        <Chip
          label={`Reimbursed${status === 'reimbursed' && q.data ? ` (${q.data.total})` : ''}`}
          active={status === 'reimbursed'}
          onPress={() => setStatus('reimbursed')}
        />
      </View>

      <Field
        value={search}
        onChangeText={setSearch}
        placeholder="Search merchant or UTR reference…"
      />

      {q.isLoading ? (
        <Loading />
      ) : items.length === 0 ? (
        <Panel>
          <EmptyState
            icon={status === 'pending' ? CheckCircle2 : Inbox}
            title={
              status === 'pending'
                ? 'No approved expenses awaiting reimbursement'
                : 'No reimbursed expenses yet'
            }
            text={
              status === 'pending'
                ? 'Once expenses are approved, they appear here until paid out.'
                : 'Completed payouts and UTR references appear here.'
            }
          />
        </Panel>
      ) : (
        <View
          className="overflow-hidden rounded-2xl border border-slate-200/70 bg-white"
          style={cardShadow}
        >
          {items.map((item, i) => (
            <View
              key={item.expenseId}
              className={`px-4 py-3.5 ${i > 0 ? 'border-t border-slate-100' : ''}`}
            >
              <Pressable
                accessibilityRole="button"
                onPress={() => nav.navigate('ExpenseDetail', { id: item.expenseId })}
                className="flex-row items-center gap-3 active:opacity-80"
              >
                <View className="min-w-0 flex-1">
                  <Text numberOfLines={1} className="text-sm font-semibold text-slate-800">
                    {item.merchant}{' '}
                    <Text className="font-normal text-slate-500">
                      · {item.submitter.name}
                    </Text>
                  </Text>
                  <Text numberOfLines={1} className="mt-0.5 text-xs text-slate-500">
                    {dayLabel(item.expenseDate)} ·{' '}
                    {PAYMENT_LABEL[item.paymentMethod] ?? item.paymentMethod} ·{' '}
                    {item.businessPurpose}
                  </Text>
                  <View className="mt-1.5 flex-row flex-wrap items-center gap-1.5">
                    <Badge
                      label={
                        item.status === 'REIMBURSED'
                          ? `Paid${item.reimbursedAt ? ` ${dayLabel(item.reimbursedAt)}` : ''}`
                          : 'Awaiting payout'
                      }
                      tone={item.status === 'REIMBURSED' ? 'green' : 'amber'}
                    />
                    {item.reference ? (
                      <Text className="font-mono text-xs text-slate-600">
                        UTR: {item.reference}
                      </Text>
                    ) : null}
                  </View>
                </View>

                <View className="items-end">
                  <Text className="text-sm font-bold text-slate-900">
                    {inr(item.amountMinor)}
                  </Text>
                  <ChevronRight size={16} color={colors.chevron} />
                </View>
              </Pressable>

              {isFinance && item.status === 'PENDING' && (
                <View className="mt-3">
                  <Btn
                    label="Mark reimbursed"
                    icon={Banknote}
                    onPress={() => setSelected(item)}
                  />
                </View>
              )}
            </View>
          ))}
        </View>
      )}

      {selected ? (
        <MarkReimbursedModal
          item={selected}
          onClose={() => setSelected(null)}
          onSaved={refresh}
        />
      ) : null}
    </Screen>
  );
}
