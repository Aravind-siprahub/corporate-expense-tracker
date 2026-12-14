import { useState } from 'react';
import { Pressable, Share, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  FileSpreadsheet,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react-native';
import { api, apiText } from '../lib/api';
import { dayLabel, inr, monthLabel, toISODate } from '../lib/format';
import {
  SEVERITY_LABEL,
  type ReportByAccount,
  type ReportByEmployee,
  type ReportGst,
  type ReportKind,
  type ReportSummary,
  type ReportTrend,
  type ReportViolations,
} from '../lib/types';
import { Badge, SeverityBadge } from '../CorpWidgets';
import {
  Btn,
  Chip,
  DateField,
  EmptyState,
  Loading,
  Notice,
  Panel,
  Screen,
  StatCard,
  colors,
  useLiveRefetch,
  useMe,
} from '../ui';

type BreakdownTab = 'by-account' | 'by-employee' | 'violations' | 'gst';

function daysAgoIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return toISODate(d);
}

function monthStartIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

function TrendSection({ data }: { data: ReportTrend | undefined }) {
  const months = data?.months ?? [];
  const maxMinor = Math.max(1, ...months.map((m) => m.approvedAmountMinor));

  return (
    <Panel title="Monthly approved spend (last 6 months)" icon={TrendingUp} tone="blue">
      {months.length === 0 ? (
        <Text className="text-sm text-slate-500">No trend data yet.</Text>
      ) : (
        <View className="gap-3">
          {months.map((m) => {
            const pct = Math.max(
              m.approvedAmountMinor > 0 ? 4 : 0,
              Math.round((m.approvedAmountMinor / maxMinor) * 100),
            );
            return (
              <View key={m.month} className="gap-1">
                <View className="flex-row items-center justify-between">
                  <Text className="text-xs font-medium text-slate-700">
                    {monthLabel(m.month)}
                  </Text>
                  <Text className="text-xs font-semibold text-slate-900">
                    {inr(m.approvedAmountMinor)}{' '}
                    <Text className="font-normal text-slate-400">
                      ({m.approvedCount})
                    </Text>
                  </Text>
                </View>
                <View className="h-2 overflow-hidden rounded-full bg-slate-100">
                  <View
                    className="h-2 rounded-full bg-primary-600"
                    style={{ width: `${pct}%` }}
                  />
                </View>
              </View>
            );
          })}
        </View>
      )}
    </Panel>
  );
}

function ByAccountView({ data }: { data: ReportByAccount | undefined }) {
  const items = data?.items ?? [];
  const total = Math.max(1, data?.totalAmountMinor ?? 0);

  if (items.length === 0) {
    return (
      <Panel>
        <EmptyState
          icon={BookOpen}
          title="No approved spend in this period"
          text="Approved expenses coded to Chart of Accounts appear here."
        />
      </Panel>
    );
  }

  return (
    <Panel title="Approved spend by account" icon={BookOpen} tone="amber">
      <View className="gap-3.5">
        {items.map((item, idx) => {
          const share = Math.round((item.amountMinor / total) * 100);
          return (
            <View
              key={item.glAccountId ?? `uncat-${idx}`}
              className={idx > 0 ? 'border-t border-slate-100 pt-3' : ''}
            >
              <View className="flex-row items-center justify-between gap-2">
                <View className="min-w-0 flex-1">
                  <Text numberOfLines={1} className="text-sm font-semibold text-slate-800">
                    {item.code ? `${item.code} · ` : ''}
                    {item.name}
                  </Text>
                  <Text className="text-xs text-slate-500">
                    {item.count} {item.count === 1 ? 'expense' : 'expenses'} · {share}%
                  </Text>
                </View>
                <Text className="text-sm font-bold text-slate-900">
                  {inr(item.amountMinor)}
                </Text>
              </View>
              <View className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
                <View
                  className="h-1.5 rounded-full bg-amber-500"
                  style={{ width: `${Math.max(4, share)}%` }}
                />
              </View>
            </View>
          );
        })}
      </View>
    </Panel>
  );
}

function ByEmployeeView({ data }: { data: ReportByEmployee | undefined }) {
  const items = data?.items ?? [];

  if (items.length === 0) {
    return (
      <Panel>
        <EmptyState
          icon={Users}
          title="No approved spend in this period"
          text="Approved expenses grouped by person appear here."
        />
      </Panel>
    );
  }

  return (
    <Panel title="Approved spend by person" icon={Users} tone="purple">
      <View className="divide-y divide-slate-100">
        {items.map((item, idx) => (
          <View
            key={item.memberId}
            className={`flex-row items-center justify-between gap-3 ${idx > 0 ? 'pt-3' : ''} pb-3`}
          >
            <View className="min-w-0 flex-1">
              <Text numberOfLines={1} className="text-sm font-semibold text-slate-800">
                {item.name}
                {item.employeeCode ? (
                  <Text className="font-normal text-slate-400">
                    {' '}
                    · {item.employeeCode}
                  </Text>
                ) : null}
              </Text>
              <Text numberOfLines={1} className="text-xs text-slate-500">
                {item.email} · {item.count}{' '}
                {item.count === 1 ? 'expense' : 'expenses'}
              </Text>
            </View>
            <Text className="text-sm font-bold text-slate-900">
              {inr(item.amountMinor)}
            </Text>
          </View>
        ))}
      </View>
    </Panel>
  );
}

function ViolationsView({
  data,
  onOpenExpense,
}: {
  data: ReportViolations | undefined;
  onOpenExpense: (id: string) => void;
}) {
  const rules = data?.byRule ?? [];
  const recent = data?.recent ?? [];

  if (!data || data.total === 0) {
    return (
      <Panel>
        <EmptyState
          icon={CheckCircle2}
          title="No policy violations in this period"
          text="Submitted expenses broke zero company rules in this date range."
        />
      </Panel>
    );
  }

  return (
    <View className="gap-4">
      <Panel title="Violations by rule" icon={AlertTriangle} tone="amber">
        <View className="gap-2.5">
          {rules.map((r) => (
            <View
              key={`${r.policyId}-${r.severity}`}
              className="flex-row items-center justify-between gap-2"
            >
              <View className="min-w-0 flex-1">
                <Text numberOfLines={1} className="text-sm font-medium text-slate-800">
                  {r.policyName}
                </Text>
              </View>
              <View className="flex-row items-center gap-2">
                <SeverityBadge
                  severity={r.severity}
                  label={SEVERITY_LABEL[r.severity]}
                />
                <Text className="w-8 text-right text-sm font-bold text-slate-900">
                  {r.count}
                </Text>
              </View>
            </View>
          ))}
        </View>
      </Panel>

      <Panel title="Recent flagged expenses" icon={AlertTriangle} tone="red">
        <View className="divide-y divide-slate-100">
          {recent.map((v, idx) => (
            <Pressable
              key={v.id}
              accessibilityRole="button"
              onPress={() => onOpenExpense(v.expenseId)}
              className={`flex-row items-center gap-3 ${idx > 0 ? 'pt-3' : ''} pb-3 active:opacity-80`}
            >
              <View className="min-w-0 flex-1">
                <Text numberOfLines={1} className="text-sm font-semibold text-slate-800">
                  {v.merchant}{' '}
                  <Text className="font-normal text-slate-500">
                    · {v.submitterName}
                  </Text>
                </Text>
                <Text numberOfLines={2} className="mt-0.5 text-xs text-slate-600">
                  {v.policyName} (v{v.policyVersion}): {v.message}
                </Text>
                <Text className="mt-0.5 text-[11px] text-slate-400">
                  {dayLabel(v.expenseDate)} · {v.expenseReference}
                </Text>
              </View>
              <View className="items-end gap-1">
                <Text className="text-sm font-bold text-slate-900">
                  {inr(v.amountMinor)}
                </Text>
                <ChevronRight size={15} color={colors.chevron} />
              </View>
            </Pressable>
          ))}
        </View>
      </Panel>
    </View>
  );
}

function GstView({
  data,
  onOpenExpense,
}: {
  data: ReportGst | undefined;
  onOpenExpense: (id: string) => void;
}) {
  const totals = data?.totals;
  const items = data?.items ?? [];

  if (!totals || items.length === 0) {
    return (
      <Panel>
        <EmptyState
          icon={FileSpreadsheet}
          title="No approved GST records in this period"
          text="Approved expenses with supplier GSTIN and tax splits appear here."
        />
      </Panel>
    );
  }

  return (
    <View className="gap-4">
      <Panel title="GST summary (approved expenses)" icon={FileSpreadsheet} tone="teal">
        <View className="gap-2">
          <View className="flex-row justify-between">
            <Text className="text-sm text-slate-500">Taxable value</Text>
            <Text className="text-sm font-semibold text-slate-900">
              {inr(totals.totalTaxableMinor)}
            </Text>
          </View>
          <View className="flex-row justify-between">
            <Text className="text-sm text-slate-500">CGST + SGST</Text>
            <Text className="text-sm font-semibold text-slate-900">
              {inr(totals.totalCgstMinor)} + {inr(totals.totalSgstMinor)}
            </Text>
          </View>
          <View className="flex-row justify-between">
            <Text className="text-sm text-slate-500">IGST</Text>
            <Text className="text-sm font-semibold text-slate-900">
              {inr(totals.totalIgstMinor)}
            </Text>
          </View>
          <View className="flex-row justify-between border-t border-slate-100 pt-2">
            <Text className="text-sm font-semibold text-slate-700">Total GST</Text>
            <Text className="text-sm font-bold text-teal-700">
              {inr(totals.totalTaxMinor)}
            </Text>
          </View>
          <View className="flex-row justify-between">
            <Text className="text-xs text-slate-500">Invoices with Supplier GSTIN</Text>
            <Text className="text-xs font-semibold text-slate-700">
              {totals.withGstinCount} of {totals.approvedCount}
            </Text>
          </View>
        </View>
      </Panel>

      <Panel title="Invoice tax breakdown" icon={BarChart3} tone="blue">
        <View className="divide-y divide-slate-100">
          {items.map((item, idx) => (
            <Pressable
              key={item.expenseId}
              accessibilityRole="button"
              onPress={() => onOpenExpense(item.expenseId)}
              className={`flex-row items-center gap-3 ${idx > 0 ? 'pt-3' : ''} pb-3 active:opacity-80`}
            >
              <View className="min-w-0 flex-1">
                <Text numberOfLines={1} className="text-sm font-semibold text-slate-800">
                  {item.merchant}{' '}
                  <Text className="font-normal text-slate-500">
                    · {item.submitterName}
                  </Text>
                </Text>
                <Text className="mt-0.5 text-xs text-slate-500">
                  {dayLabel(item.expenseDate)}
                  {item.invoiceNumber ? ` · Inv ${item.invoiceNumber}` : ''}
                </Text>
                <View className="mt-1 flex-row flex-wrap items-center gap-1.5">
                  {item.supplierGstin ? (
                    <Badge label={item.supplierGstin} tone="teal" />
                  ) : (
                    <Badge label="No GSTIN" tone="slate" />
                  )}
                  <Text className="text-xs text-slate-600">
                    Tax {inr(item.totalTaxMinor)}
                  </Text>
                </View>
              </View>
              <View className="items-end">
                <Text className="text-sm font-bold text-slate-900">
                  {inr(item.grossMinor)}
                </Text>
                <Text className="text-[11px] text-slate-400">
                  Taxable {inr(item.taxableMinor)}
                </Text>
              </View>
            </Pressable>
          ))}
        </View>
      </Panel>
    </View>
  );
}

export function ReportsScreen() {
  const nav = useNavigation<any>();
  const me = useMe();
  const live = useLiveRefetch();
  const role = me.data?.organization?.role;
  const canView = role === 'MANAGER' || role === 'FINANCE_ADMIN';

  const [from, setFrom] = useState(monthStartIso);
  const [to, setTo] = useState(() => toISODate(new Date()));
  const [tab, setTab] = useState<BreakdownTab>('by-account');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);

  const rangeValid = Boolean(from && to && from <= to);
  const rangeQs = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

  const summaryQ = useQuery({
    queryKey: ['reports', 'summary', from, to],
    queryFn: () => api<ReportSummary>('GET', `/corp/reports/summary?${rangeQs}`),
    enabled: canView && rangeValid,
    refetchInterval: live,
  });

  const trendQ = useQuery({
    queryKey: ['reports', 'trend'],
    queryFn: () => api<ReportTrend>('GET', '/corp/reports/trend?months=6'),
    enabled: canView,
    refetchInterval: live,
  });

  const byAccountQ = useQuery({
    queryKey: ['reports', 'by-account', from, to],
    queryFn: () => api<ReportByAccount>('GET', `/corp/reports/by-account?${rangeQs}`),
    enabled: canView && rangeValid && tab === 'by-account',
  });

  const byEmployeeQ = useQuery({
    queryKey: ['reports', 'by-employee', from, to],
    queryFn: () => api<ReportByEmployee>('GET', `/corp/reports/by-employee?${rangeQs}`),
    enabled: canView && rangeValid && tab === 'by-employee',
  });

  const violationsQ = useQuery({
    queryKey: ['reports', 'violations', from, to],
    queryFn: () => api<ReportViolations>('GET', `/corp/reports/violations?${rangeQs}`),
    enabled: canView && rangeValid && tab === 'violations',
  });

  const gstQ = useQuery({
    queryKey: ['reports', 'gst', from, to],
    queryFn: () => api<ReportGst>('GET', `/corp/reports/gst?${rangeQs}`),
    enabled: canView && rangeValid && tab === 'gst',
  });

  if (me.isLoading) {
    return (
      <Screen title="Reports & GST">
        <Loading />
      </Screen>
    );
  }

  if (!canView) {
    return (
      <Screen title="Reports & GST">
        <Panel>
          <Text className="text-sm text-slate-600">
            Reports are available to managers and finance admins.
          </Text>
        </Panel>
      </Screen>
    );
  }

  const exportKind = (report: ReportKind) => {
    setExportError(null);
    setExporting(true);
    apiText(`/corp/reports/export?report=${report}&${rangeQs}`)
      .then((csv) =>
        Share.share({
          title: `report-${report}-${from}-to-${to}.csv`,
          message: csv,
        }),
      )
      .catch((err) => setExportError(err))
      .finally(() => setExporting(false));
  };

  const activeError =
    (!rangeValid ? new Error('End date must be on or after the start date.') : null) ??
    exportError ??
    summaryQ.error ??
    trendQ.error ??
    byAccountQ.error ??
    byEmployeeQ.error ??
    violationsQ.error ??
    gstQ.error;

  const s = summaryQ.data;

  const refreshAll = () => {
    void summaryQ.refetch();
    void trendQ.refetch();
    if (tab === 'by-account') void byAccountQ.refetch();
    if (tab === 'by-employee') void byEmployeeQ.refetch();
    if (tab === 'violations') void violationsQ.refetch();
    if (tab === 'gst') void gstQ.refetch();
  };

  return (
    <Screen
      title="Reports & GST"
      subtitle={
        role === 'FINANCE_ADMIN'
          ? 'Organisation-wide spend, GST input tax, rule compliance, and CSV exports'
          : 'Spend, compliance, and CSV exports for your team'
      }
      onRefresh={refreshAll}
      refreshing={summaryQ.isRefetching}
      action={
        <Btn
          label={exporting ? 'Exporting…' : 'Export CSV'}
          variant="ghost"
          icon={Download}
          disabled={exporting || !rangeValid}
          onPress={() => exportKind(tab)}
        />
      }
    >
      <Notice error={activeError} />

      <Panel title="Date range" icon={BarChart3} tone="blue">
        <View className="gap-3">
          <View className="flex-row flex-wrap gap-2">
            <Chip
              label="This month"
              active={from === monthStartIso() && to === toISODate(new Date())}
              onPress={() => {
                setFrom(monthStartIso());
                setTo(toISODate(new Date()));
              }}
            />
            <Chip
              label="Last 30 days"
              active={from === daysAgoIso(29)}
              onPress={() => {
                setFrom(daysAgoIso(29));
                setTo(toISODate(new Date()));
              }}
            />
            <Chip
              label="Last 90 days"
              active={from === daysAgoIso(89)}
              onPress={() => {
                setFrom(daysAgoIso(89));
                setTo(toISODate(new Date()));
              }}
            />
          </View>
          <View className="flex-row gap-2.5">
            <View className="flex-1">
              <DateField
                label="From"
                value={from}
                onChange={setFrom}
                maximumDate={new Date()}
              />
            </View>
            <View className="flex-1">
              <DateField
                label="To"
                value={to}
                onChange={setTo}
                maximumDate={new Date()}
              />
            </View>
          </View>
          <Btn
            label={exporting ? 'Exporting…' : 'Export full expenses CSV'}
            variant="ghost"
            icon={FileSpreadsheet}
            disabled={exporting || !rangeValid}
            onPress={() => exportKind('expenses')}
          />
        </View>
      </Panel>

      {summaryQ.isLoading ? (
        <Loading />
      ) : s ? (
        <View className="flex-row flex-wrap gap-3">
          <StatCard
            compact
            label="Approved spend"
            value={inr(s.approvedAmountMinor)}
            tone="green"
            icon={CheckCircle2}
            hint={`${s.approvedCount} approved · ${s.rejectedCount} rejected`}
          />
          <StatCard
            compact
            label="Pending approval"
            value={inr(s.pendingApprovalAmountMinor)}
            tone="blue"
            icon={Clock}
            hint={`${s.pendingApprovalCount} waiting${s.needsClarificationCount ? ` · ${s.needsClarificationCount} question` : ''}`}
          />
          <StatCard
            compact
            label="Awaiting payout"
            value={inr(s.reimbursement.pendingAmountMinor)}
            tone="amber"
            icon={Wallet}
            hint={`${s.reimbursement.pendingCount} pending · ${s.reimbursement.reimbursedCount} paid`}
            onPress={() => nav.navigate('Reimbursements')}
          />
          <StatCard
            compact
            label="Rule violations"
            value={String(s.violationCount)}
            tone={s.violationCount > 0 ? 'red' : 'teal'}
            icon={AlertTriangle}
            hint={s.violationCount > 0 ? 'Tap Violations below' : 'All within rules'}
            onPress={() => setTab('violations')}
          />
        </View>
      ) : null}

      <TrendSection data={trendQ.data} />

      <View className="flex-row flex-wrap gap-2">
        <Chip
          label="By account"
          active={tab === 'by-account'}
          onPress={() => setTab('by-account')}
        />
        <Chip
          label="By person"
          active={tab === 'by-employee'}
          onPress={() => setTab('by-employee')}
        />
        <Chip
          label={`Violations${s ? ` (${s.violationCount})` : ''}`}
          active={tab === 'violations'}
          onPress={() => setTab('violations')}
        />
        <Chip
          label="GST report"
          active={tab === 'gst'}
          onPress={() => setTab('gst')}
        />
      </View>

      {tab === 'by-account' &&
        (byAccountQ.isLoading ? <Loading /> : <ByAccountView data={byAccountQ.data} />)}
      {tab === 'by-employee' &&
        (byEmployeeQ.isLoading ? <Loading /> : <ByEmployeeView data={byEmployeeQ.data} />)}
      {tab === 'violations' &&
        (violationsQ.isLoading ? (
          <Loading />
        ) : (
          <ViolationsView
            data={violationsQ.data}
            onOpenExpense={(id) => nav.navigate('ExpenseDetail', { id })}
          />
        ))}
      {tab === 'gst' &&
        (gstQ.isLoading ? (
          <Loading />
        ) : (
          <GstView
            data={gstQ.data}
            onOpenExpense={(id) => nav.navigate('ExpenseDetail', { id })}
          />
        ))}
    </Screen>
  );
}
