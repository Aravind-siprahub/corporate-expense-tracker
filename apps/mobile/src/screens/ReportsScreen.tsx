import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react-native';
import { api } from '../lib/api';
import { dayLabel, inr, monthLabel, toISODate } from '../lib/format';
import {
  SEVERITY_LABEL,
  type ReportByAccount,
  type ReportByDepartment,
  type ReportByEmployee,
  type ReportGst,
  type ReportSummary,
  type ReportTrend,
  type ReportViolations,
} from '../lib/types';
import { Badge, SeverityBadge } from '../CorpWidgets';
import {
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

type BreakdownTab = 'by-account' | 'by-employee' | 'by-department' | 'violations' | 'gst';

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

function ByDepartmentView({ data }: { data: ReportByDepartment | undefined }) {
  const items = data?.items ?? [];
  return (
    <Panel title="Approved spend by department" icon={Users} tone="purple">
      {items.length ? (
        <View className="divide-y divide-slate-100">
          <Text className="pb-2 text-xs text-slate-500">Grouped by current department assignment.</Text>
          {items.map((item) => (
            <View key={item.departmentId ?? 'unassigned'} className="flex-row items-center gap-3 py-3">
              <View className="min-w-0 flex-1">
                <Text className="text-sm font-semibold text-slate-800">{item.name}</Text>
                <Text className="text-xs text-slate-500">
                  {item.count} {item.count === 1 ? 'expense' : 'expenses'}{item.costCentre ? ` · ${item.costCentre}` : ''}
                </Text>
              </View>
              <Text className="text-sm font-bold text-slate-900">{inr(item.amountMinor)}</Text>
            </View>
          ))}
        </View>
      ) : <EmptyState icon={Users} title="No approved spend in this period" />}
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

  const byDepartmentQ = useQuery({
    queryKey: ['reports', 'by-department', from, to],
    queryFn: () => api<ReportByDepartment>('GET', `/corp/reports/by-department?${rangeQs}`),
    enabled: canView && rangeValid && tab === 'by-department',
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

  const activeQuery = {
    'by-account': byAccountQ,
    'by-employee': byEmployeeQ,
    'by-department': byDepartmentQ,
    violations: violationsQ,
    gst: gstQ,
  }[tab];

  const s = summaryQ.data;

  const refreshAll = () => {
    void trendQ.refetch();
    if (!rangeValid) return;
    void summaryQ.refetch();
    if (tab === 'by-account') void byAccountQ.refetch();
    if (tab === 'by-employee') void byEmployeeQ.refetch();
    if (tab === 'by-department') void byDepartmentQ.refetch();
    if (tab === 'violations') void violationsQ.refetch();
    if (tab === 'gst') void gstQ.refetch();
  };

  return (
    <Screen
      title="Reports & GST"
      subtitle={
        role === 'FINANCE_ADMIN'
          ? 'Organisation-wide spend, GST input tax and policy compliance'
          : 'Spend and policy compliance for your team'
      }
      onRefresh={refreshAll}
      refreshing={summaryQ.isRefetching}
    >
      {!rangeValid && <Notice error="Choose an end date on or after the start date." />}
      {rangeValid && <Notice error={activeQuery.error} onRetry={() => void activeQuery.refetch()} retrying={activeQuery.isFetching} />}
      {rangeValid && <Notice error={summaryQ.error} onRetry={() => void summaryQ.refetch()} retrying={summaryQ.isFetching} />}
      <Notice error={trendQ.error} onRetry={() => void trendQ.refetch()} retrying={trendQ.isFetching} />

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

      {trendQ.data && <TrendSection data={trendQ.data} />}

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
          label="By department"
          active={tab === 'by-department'}
          onPress={() => setTab('by-department')}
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

      {rangeValid && tab === 'by-account' && (byAccountQ.isLoading || byAccountQ.data) &&
        (byAccountQ.isLoading ? <Loading /> : <ByAccountView data={byAccountQ.data} />)}
      {rangeValid && tab === 'by-employee' && (byEmployeeQ.isLoading || byEmployeeQ.data) &&
        (byEmployeeQ.isLoading ? <Loading /> : <ByEmployeeView data={byEmployeeQ.data} />)}
      {rangeValid && tab === 'by-department' && (byDepartmentQ.isLoading || byDepartmentQ.data) &&
        (byDepartmentQ.isLoading ? <Loading /> : <ByDepartmentView data={byDepartmentQ.data} />)}
      {rangeValid && tab === 'violations' && (violationsQ.isLoading || violationsQ.data) &&
        (violationsQ.isLoading ? (
          <Loading />
        ) : (
          <ViolationsView
            data={violationsQ.data}
            onOpenExpense={(id) => nav.navigate('ExpenseDetail', { id })}
          />
        ))}
      {rangeValid && tab === 'gst' && (gstQ.isLoading || gstQ.data) &&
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
