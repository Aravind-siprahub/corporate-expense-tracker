import { useRef, useState, type ComponentRef } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { isValidGstin } from '@repo/validators';
import { ApiError, api } from '../lib/api';
import {
  dateString,
  formatAmountInput,
  parseISODate,
  toPaise,
  toRupeesText,
} from '../lib/format';
import {
  EDITABLE_STATUSES,
  PAYMENT_LABEL,
  toMinorOptional,
  type ExpenseDetail,
  type ExpenseRow,
  type GlAccount,
} from '../lib/types';
import { ViolationList } from '../CorpWidgets';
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

export const LOW_CONFIDENCE_THRESHOLD = 0.75;

export interface ExpenseValues {
  merchant: string;
  expenseDate: string;
  amountMinor: number;
  paymentMethod: string;
  glAccountId: string | null;
  businessPurpose: string;
  projectRef: string | null;
  supplierGstin: string | null;
  invoiceNumber: string | null;
  taxCgstMinor: number | null;
  taxSgstMinor: number | null;
  taxIgstMinor: number | null;
  taxTotalMinor: number | null;
}

const blankToNull = (v: string) => v.trim() || null;
const taxText = (v: number | null | undefined) => (v == null ? '' : toRupeesText(v));

function ConfidencePill({ score }: { score?: number }) {
  if (score === undefined || score >= LOW_CONFIDENCE_THRESHOLD) return null;
  const pct = Math.round(score * 100);
  return (
    <View className="ml-2 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5">
      <Text className="text-[10px] font-semibold text-amber-800">
        Check ({pct}%)
      </Text>
    </View>
  );
}

function LabelRow({ text, score }: { text: string; score?: number }) {
  return (
    <View className="mb-1.5 flex-row items-center">
      <Text className="text-xs font-medium text-slate-500">{text}</Text>
      <ConfidencePill score={score} />
    </View>
  );
}

export function CorporateExpenseForm({
  initial,
  fieldConfidence,
  suggestedAccountNote,
  hints,
  allowDraft = true,
  submitLabel = 'Submit for approval',
  secondaryLabel = 'Save as draft',
  busy,
  error,
  onSave,
  onCancel,
}: {
  initial?: Partial<ExpenseRow>;
  fieldConfidence?: Record<string, number> | null;
  suggestedAccountNote?: string | null;
  hints?: { purpose?: string; paidBy?: string };
  allowDraft?: boolean;
  submitLabel?: string;
  secondaryLabel?: string;
  busy: boolean;
  error?: unknown;
  onSave: (values: ExpenseValues, submit: boolean) => void;
  onCancel: () => void;
}) {
  const [merchant, setMerchant] = useState(initial?.merchant ?? '');
  const [date, setDate] = useState(initial?.expenseDate ?? dateString());
  const [amount, setAmount] = useState(
    initial?.amountMinor != null ? toRupeesText(initial.amountMinor) : '',
  );
  const [method, setMethod] = useState(initial?.paymentMethod ?? 'UPI');
  const [accountId, setAccountId] = useState(initial?.glAccountId ?? '');
  const [purpose, setPurpose] = useState(initial?.businessPurpose ?? '');
  const [project, setProject] = useState(initial?.projectRef ?? '');
  const [gstin, setGstin] = useState(initial?.supplierGstin ?? '');
  const [invoice, setInvoice] = useState(initial?.invoiceNumber ?? '');
  const [cgst, setCgst] = useState(taxText(initial?.taxCgstMinor));
  const [sgst, setSgst] = useState(taxText(initial?.taxSgstMinor));
  const [igst, setIgst] = useState(taxText(initial?.taxIgstMinor));
  const [total, setTotal] = useState(taxText(initial?.taxTotalMinor));
  const [localError, setLocalError] = useState<{ field: string; message: string } | null>(null);
  const [gstinError, setGstinError] = useState(false);
  const merchantRef = useRef<ComponentRef<typeof TextInput>>(null);
  const amountRef = useRef<ComponentRef<typeof TextInput>>(null);
  const purposeRef = useRef<ComponentRef<typeof TextInput>>(null);

  const hasInitialGst = !!(
    initial &&
    (initial.supplierGstin ||
      initial.invoiceNumber ||
      initial.taxTotalMinor != null ||
      (fieldConfidence?.supplierGstin !== undefined &&
        fieldConfidence.supplierGstin < LOW_CONFIDENCE_THRESHOLD))
  );
  const [showGst, setShowGst] = useState(hasInitialGst);

  const accounts = useQuery({
    queryKey: ['accounts', 'active'],
    queryFn: () => api<GlAccount[]>('GET', '/corp/accounts?active=true'),
  });

  const invalid = (field: string, message: string) => {
    setLocalError({ field, message });
    if (field === 'tax') setShowGst(true);
    const inputs: Record<string, typeof merchantRef> = {
      merchant: merchantRef,
      amount: amountRef,
      purpose: purposeRef,
    };
    inputs[field]?.current?.focus();
    return null;
  };
  const fieldNotice = (field: string) =>
    localError?.field === field ? <Notice error={localError.message} /> : null;
  const clearError = (field: string) =>
    setLocalError((current) => current?.field === field ? null : current);

  const build = (): ExpenseValues | null => {
    if (merchant.trim().length < 2) {
      return invalid('merchant', 'Enter the merchant name (at least 2 characters).');
    }
    const expenseDay = parseISODate(date);
    if (!expenseDay || date.trim() > dateString()) {
      return invalid('date', 'Choose an expense date that is today or earlier.');
    }
    if (!method) {
      return invalid('method', 'Choose how this was paid.');
    }
    const paise = toPaise(amount);
    if (paise == null) {
      return invalid('amount', 'Enter an amount greater than zero.');
    }
    if (purpose.trim().length < 3) {
      return invalid('purpose', 'Enter the business purpose (at least 3 characters).');
    }
    const tax = [cgst, sgst, igst, total].map(toMinorOptional);
    if (tax.some((t) => t === undefined)) {
      return invalid('tax', 'Tax amounts must be numbers, zero or more.');
    }
    if (gstin.trim() && !isValidGstin(gstin)) {
      setLocalError(null);
      setShowGst(true);
      setGstinError(true);
      return null;
    }
    setLocalError(null);
    return {
      merchant: merchant.trim(),
      expenseDate: date.trim(),
      amountMinor: paise,
      paymentMethod: method,
      glAccountId: accountId || null,
      businessPurpose: purpose.trim(),
      projectRef: blankToNull(project),
      supplierGstin: blankToNull(gstin)?.toUpperCase() ?? null,
      invoiceNumber: blankToNull(invoice),
      taxCgstMinor: tax[0] as number | null,
      taxSgstMinor: tax[1] as number | null,
      taxIgstMinor: tax[2] as number | null,
      taxTotalMinor: tax[3] as number | null,
    };
  };

  const triggerSave = (submit: boolean) => {
    const v = build();
    if (v) onSave(v, submit);
  };

  return (
    <View className="gap-4">
      <Notice error={error} />

      <View>
        <LabelRow text="Merchant" score={fieldConfidence?.merchant} />
        <Field
          ref={merchantRef}
          accessibilityLabel="Merchant"
          value={merchant}
          onChangeText={(value) => { setMerchant(value); clearError('merchant'); }}
          placeholder="e.g. Taxi Co"
          maxLength={120}
        />
        {fieldNotice('merchant')}
      </View>

      <View>
        <LabelRow text="Amount (₹)" score={fieldConfidence?.amountMinor} />
        <View className="flex-row items-center rounded-xl border border-slate-200 bg-white px-3.5">
          <Text className="text-lg font-semibold text-slate-400">₹</Text>
          <TextInput
            ref={amountRef}
            className="flex-1 py-3 pl-2 text-lg font-semibold text-slate-900"
            value={amount}
            onChangeText={(t) => { setAmount(formatAmountInput(t)); clearError('amount'); }}
            keyboardType="decimal-pad"
            placeholder="0"
            placeholderTextColor={colors.faint}
            accessibilityLabel="Amount in rupees"
          />
        </View>
        {fieldNotice('amount')}
      </View>

      <View>
        <LabelRow text="Date" score={fieldConfidence?.expenseDate} />
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8, paddingBottom: 8 }}
        >
          <Chip
            label="Today"
            active={date === dateString()}
            onPress={() => { setDate(dateString()); clearError('date'); }}
          />
          <Chip
            label="Yesterday"
            active={date === dateString(-1)}
            onPress={() => { setDate(dateString(-1)); clearError('date'); }}
          />
        </ScrollView>
        <DateField
          value={date}
          onChange={(value) => { setDate(value); clearError('date'); }}
          maximumDate={new Date()}
          placeholder="Select date"
        />
        {fieldNotice('date')}
      </View>

      <View>
        <LabelRow text="Paid by" />
        <View className="flex-row flex-wrap gap-2">
          {Object.entries(PAYMENT_LABEL).map(([k, label]) => (
            <Chip
              key={k}
              label={label}
              active={method === k}
              onPress={() => { setMethod(k); clearError('method'); }}
            />
          ))}
        </View>
        {fieldNotice('method')}
        {hints?.paidBy ? (
          <Text className="mt-1 text-xs text-slate-500">{hints.paidBy}</Text>
        ) : null}
      </View>

      {((accounts.data?.length ?? 0) > 0 || initial?.glAccountId) && (
        <View>
          <LabelRow text="Account (optional)" />
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8 }}
          >
            <Chip
              label="Not chosen"
              active={!accountId}
              onPress={() => setAccountId('')}
            />
            {initial?.glAccount &&
              !accounts.data?.some((a) => a.id === initial.glAccount!.id) && (
                <Chip
                  label={`${initial.glAccount.code} ${initial.glAccount.name} (inactive)`}
                  active={accountId === initial.glAccount.id}
                  onPress={() => setAccountId(initial.glAccount!.id)}
                />
              )}
            {(accounts.data ?? []).map((a) => (
              <Chip
                key={a.id}
                label={`${a.code} ${a.name}`}
                active={accountId === a.id}
                onPress={() => setAccountId(a.id)}
              />
            ))}
          </ScrollView>
          {suggestedAccountNote ? (
            <Text className="mt-1.5 text-xs text-primary-700">
              {suggestedAccountNote}
            </Text>
          ) : null}
        </View>
      )}

      <View>
        <LabelRow text="Business purpose" />
        <Field
          ref={purposeRef}
          accessibilityLabel="Business purpose"
          value={purpose}
          onChangeText={(value) => { setPurpose(value); clearError('purpose'); }}
          placeholder="e.g. Client meeting at Pune office"
          maxLength={300}
          multiline
        />
        {fieldNotice('purpose')}
        {hints?.purpose ? (
          <Text className="mt-1 text-xs text-amber-700">{hints.purpose}</Text>
        ) : null}
      </View>

      <Field
        label="Project or client (optional)"
        value={project}
        onChangeText={setProject}
        placeholder="e.g. PRJ-204"
        maxLength={80}
      />

      <View className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
        <Pressable
          onPress={() => setShowGst((v) => !v)}
          accessibilityRole="button"
          className="flex-row items-center justify-between py-1"
        >
          <Text className="text-sm font-semibold text-slate-700">
            GST details (optional)
          </Text>
          {showGst ? (
            <ChevronUp size={18} color={colors.muted} />
          ) : (
            <ChevronDown size={18} color={colors.muted} />
          )}
        </Pressable>

        {showGst && (
          <View className="mt-3 gap-3">
            <View>
              <LabelRow text="Supplier GSTIN (15 characters)" score={fieldConfidence?.supplierGstin} />
              <Field
                value={gstin}
                  accessibilityLabel="Supplier GSTIN"
                  onChangeText={(t) => { setGstin(t.toUpperCase()); setGstinError(false); }}
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={15}
                placeholder="e.g. 27AAPFU0939F1ZV"
              />
            </View>
            <View>
              <LabelRow text="Invoice number" score={fieldConfidence?.invoiceNumber} />
              <Field
                value={invoice}
                onChangeText={setInvoice}
                maxLength={60}
                placeholder="INV-2026-01"
              />
            </View>
            <View className="flex-row gap-3">
              <View className="flex-1">
                <LabelRow text="CGST (₹)" score={fieldConfidence?.taxCgstMinor} />
                <Field
                  value={cgst}
                  onChangeText={(t) => { setCgst(formatAmountInput(t)); clearError('tax'); }}
                  keyboardType="decimal-pad"
                  placeholder="0"
                />
              {gstinError && <Notice error="Enter a valid 15-character supplier GSTIN." />}
              </View>
              <View className="flex-1">
                <LabelRow text="SGST (₹)" score={fieldConfidence?.taxSgstMinor} />
                <Field
                  value={sgst}
                  onChangeText={(t) => { setSgst(formatAmountInput(t)); clearError('tax'); }}
                  keyboardType="decimal-pad"
                  placeholder="0"
                />
              </View>
            </View>
            <View className="flex-row gap-3">
              <View className="flex-1">
                <LabelRow text="IGST (₹)" score={fieldConfidence?.taxIgstMinor} />
                <Field
                  value={igst}
                  onChangeText={(t) => { setIgst(formatAmountInput(t)); clearError('tax'); }}
                  keyboardType="decimal-pad"
                  placeholder="0"
                />
              </View>
              <View className="flex-1">
                <LabelRow text="Total tax (₹)" score={fieldConfidence?.taxTotalMinor} />
                <Field
                  value={total}
                  onChangeText={(t) => { setTotal(formatAmountInput(t)); clearError('tax'); }}
                  keyboardType="decimal-pad"
                  placeholder="0"
                />
              </View>
            </View>
            {fieldNotice('tax')}
            <Text className="text-xs text-slate-500">
              Use CGST and SGST for same-state purchases, or IGST for other-state purchases.
            </Text>
          </View>
        )}
      </View>

      <View className="gap-2.5 pt-2">
        <Btn
          label={busy ? 'Saving…' : submitLabel}
          onPress={() => triggerSave(true)}
          disabled={busy}
        />
        {allowDraft && (
          <Btn
            label={secondaryLabel}
            variant="ghost"
            onPress={() => triggerSave(false)}
            disabled={busy}
          />
        )}
        <Btn
          label="Cancel"
          variant="ghost"
          onPress={onCancel}
          disabled={busy}
        />
      </View>
    </View>
  );
}

export function ExpenseFormScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const qc = useQueryClient();
  const me = useMe();
  const id: string | undefined = route.params?.id;
  const createRequests = useRef(new Map<string, string>());

  const existing = useQuery({
    queryKey: ['expense', id],
    queryFn: () => api<ExpenseDetail>('GET', `/corp/expenses/${id}`),
    enabled: !!id,
  });

  const create = useMutation({
    mutationFn: (v: { values: ExpenseValues; submit: boolean }) => {
      const payload = { ...v.values, submit: v.submit };
      const signature = JSON.stringify(payload);
      let requestId = createRequests.current.get(signature);
      if (!requestId) {
        requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2).padEnd(12, '0')}`;
        createRequests.current.set(signature, requestId);
      }
      return api<ExpenseRow>('POST', '/corp/expenses', {
        ...payload,
        requestId,
      });
    },
    onSuccess: (e) => {
      qc.invalidateQueries({ queryKey: ['expenses'] });
      nav.replace('ExpenseDetail', { id: e.id });
    },
  });

  const update = useMutation({
    mutationFn: async (v: { values: ExpenseValues; submit: boolean }) => {
      await api('PATCH', `/corp/expenses/${id}`, v.values);
      if (v.submit && existing.data?.status === 'DRAFT') {
        await api('POST', `/corp/expenses/${id}/submit`);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['expense', id] });
      qc.invalidateQueries({ queryKey: ['expenses'] });
      qc.invalidateQueries({ queryKey: ['approvals'] });
      nav.goBack();
    },
  });

  if (id && existing.isLoading) {
    return (
      <Screen>
        <Loading />
      </Screen>
    );
  }

  if (id) {
    const e = existing.data;
    const mine = e && e.submitter.id === me.data?.organization?.memberId;
    if (existing.error || !e || !mine || !EDITABLE_STATUSES.includes(e.status)) {
      return (
        <Screen title="Edit expense">
          <Notice error={existing.error ?? new Error('This expense cannot be edited.')} />
          <Btn label="Back" variant="ghost" onPress={() => nav.goBack()} />
        </Screen>
      );
    }
    const submitted = e.status !== 'DRAFT';
    const violations =
      update.error instanceof ApiError
        ? update.error.data?.details?.violations
        : undefined;

    return (
      <Screen
        title="Edit expense"
        subtitle={
          submitted
            ? 'Changing the amount, date or merchant keeps this waiting for approval and is recorded in the history.'
            : undefined
        }
      >
        <Panel>
          {violations && (
            <View className="mb-4">
              <Text className="mb-2 text-xs font-semibold text-rose-800">
                This edit breaks a company rule:
              </Text>
              <ViolationList items={violations} />
            </View>
          )}
          <CorporateExpenseForm
            initial={e}
            allowDraft={!submitted}
            submitLabel={submitted ? 'Save changes' : 'Submit for approval'}
            busy={update.isPending}
            error={violations ? null : update.error}
            onSave={(values, submit) => update.mutate({ values, submit })}
            onCancel={() => nav.goBack()}
          />
        </Panel>
      </Screen>
    );
  }

  const violations =
    create.error instanceof ApiError
      ? create.error.data?.details?.violations
      : undefined;

  return (
    <Screen title="Add expense" subtitle="Enter the details of a business expense">
      <Panel>
        {violations && (
          <View className="mb-4">
            <Text className="mb-2 text-xs font-semibold text-rose-800">
              This could not be submitted. Fix it, or save it as a draft:
            </Text>
            <ViolationList items={violations} />
          </View>
        )}
        <CorporateExpenseForm
          busy={create.isPending}
          error={violations ? null : create.error}
          onSave={(values, submit) => create.mutate({ values, submit })}
          onCancel={() => nav.goBack()}
        />
      </Panel>
    </Screen>
  );
}
