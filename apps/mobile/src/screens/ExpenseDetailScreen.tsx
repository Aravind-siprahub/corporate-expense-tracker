import { useEffect, useRef, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  CircleHelp,
  Gavel,
  History,
  Paperclip,
  Pencil,
  Receipt,
  Send,
  ShieldCheck,
  Trash2,
  Undo2,
  XCircle,
} from 'lucide-react-native';
import { ApiError, api } from '../lib/api';
import { dayLabel, inr } from '../lib/format';
import {
  ACTION_LABEL,
  EDITABLE_STATUSES,
  PAYMENT_LABEL,
  timelineNote,
  type ApprovalQueuePage,
  type ExpenseDetail,
  type ExpenseStatus,
  type Person,
} from '../lib/types';
import { DuplicateNotice, ReceiptPreview, StatusBadge, ViolationList, Badge } from '../CorpWidgets';
import {
  Btn,
  Chip,
  Field,
  Loading,
  Notice,
  Panel,
  Screen,
  useMe,
} from '../ui';

const DECISION_TEXT = {
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  NEEDS_CLARIFICATION: 'Question asked',
} as const;

const DECISION_COLOR = {
  APPROVED: 'text-emerald-700',
  REJECTED: 'text-rose-700',
  NEEDS_CLARIFICATION: 'text-amber-700',
} as const;

function WaiverForm({ id, onDone }: { id: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const waiver = useMutation({
    mutationFn: () => api('POST', `/corp/violations/${id}/waive`, { reason: reason.trim() }),
    onSuccess: () => {
      setOpen(false);
      setReason('');
      onDone();
    },
  });
  return (
    <View className="mt-2 gap-2">
      {open ? (
        <>
          <Field label="Waiver reason" value={reason} onChangeText={setReason} maxLength={500} multiline />
          <Notice error={waiver.error} />
          <Btn label="Confirm waiver" onPress={() => waiver.mutate()} disabled={reason.trim().length < 3 || waiver.isPending} />
          <Btn label="Cancel" variant="ghost" disabled={waiver.isPending} onPress={() => setOpen(false)} />
        </>
      ) : <Btn label="Waive violation" variant="ghost" onPress={() => setOpen(true)} />}
    </View>
  );
}

function DetailRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <View className="flex-row items-start justify-between gap-4 py-1.5">
      <Text className="text-sm text-slate-500">{label}</Text>
      <Text className={`flex-1 text-right text-sm text-slate-800 ${mono ? 'font-mono' : ''}`}>
        {value}
      </Text>
    </View>
  );
}

function ReviewerPicker({ expense, onSaved }: { expense: ExpenseDetail; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const people = useQuery({
    queryKey: ['people'],
    queryFn: () => api<Person[]>('GET', '/corp/employees'),
    enabled: open,
  });
  const assign = useMutation({
    mutationFn: (memberId: string) => api('POST', `/corp/approvals/${expense.id}/assign-reviewer`, { memberId }),
    onSuccess: () => { setOpen(false); setSelected(null); onSaved(); },
  });
  const eligible = people.data?.filter((person) =>
    person.active && person.id !== expense.submitter.id &&
      person.role === (expense.approvalStage === 'PENDING_MANAGER_APPROVAL' ? 'MANAGER' : 'FINANCE_ADMIN'),
  );
  return (
    <View className="gap-2">
      <Btn label={open ? 'Close reviewer selection' : 'Assign reviewer'} variant="ghost" disabled={assign.isPending}
        onPress={() => { assign.reset(); setOpen(!open); }} />
      {assign.isSuccess && <Notice tone="success" onDismiss={assign.reset}>Reviewer assigned.</Notice>}
      {open && <>
        <Notice error={assign.error} />
        <Notice error={people.error} onRetry={() => void people.refetch()} retrying={people.isFetching} />
        {people.isPending && <Loading />}
        {eligible?.length === 0 && <Text className="text-sm text-slate-600">No eligible reviewer is available.</Text>}
        <View className="flex-row flex-wrap gap-2">
          {eligible?.map((person) => (
            <Chip key={person.id} label={person.name} active={selected === person.id} onPress={() => {
              if (!assign.isPending) setSelected(person.id);
            }} />
          ))}
        </View>
        {eligible && eligible.length > 0 && <Btn label={assign.isPending ? 'Assigning…' : 'Confirm reviewer'}
          disabled={!selected || assign.isPending} onPress={() => selected && assign.mutate(selected)} />}
      </>}
    </View>
  );
}

function DecisionPanel({ expenseId, sendToFinance, onDone }: { expenseId: string; sendToFinance: boolean; onDone: (status: ExpenseStatus) => Promise<void> }) {
  const [comment, setComment] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const decide = useMutation({
    mutationFn: (decision: 'APPROVED' | 'REJECTED' | 'NEEDS_CLARIFICATION') =>
      api<{ id: string; status: ExpenseStatus }>('POST', `/corp/approvals/${expenseId}/decision`, {
        decision,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      }),
    onSuccess: ({ status }) => {
      setComment('');
      return onDone(status);
    },
  });

  const go = (d: 'APPROVED' | 'REJECTED' | 'NEEDS_CLARIFICATION') => {
    if (d !== 'APPROVED' && comment.trim().length < 3) {
      setLocalError('Please write a short reason first (at least 3 characters).');
      return;
    }
    setLocalError(null);
    decide.mutate(d);
  };

  return (
    <Panel title="Your decision" icon={Gavel} tone="blue">
      <View className="gap-3">
        <Notice error={localError ? new Error(localError) : decide.error} />
        <Field
          label="Comment (needed to reject or ask a question)"
          value={comment}
          onChangeText={(value) => { setComment(value); setLocalError(null); }}
          placeholder="Add a note or question…"
          maxLength={500}
          multiline
        />
        <View className="gap-2">
          <Btn
            label={sendToFinance ? 'Approve and send to finance' : 'Approve'}
            icon={CheckCircle2}
            disabled={decide.isPending}
            onPress={() => go('APPROVED')}
          />
          <View className="flex-row gap-2">
            <View className="flex-1">
              <Btn
                label="Ask a question"
                variant="ghost"
                icon={CircleHelp}
                disabled={decide.isPending}
                onPress={() => go('NEEDS_CLARIFICATION')}
              />
            </View>
            <View className="flex-1">
              <Btn
                label="Reject"
                variant="danger"
                icon={XCircle}
                disabled={decide.isPending}
                onPress={() => go('REJECTED')}
              />
            </View>
          </View>
        </View>
      </View>
    </Panel>
  );
}

export function ExpenseDetailScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const qc = useQueryClient();
  const me = useMe();
  const id: string = route.params?.id;

  const q = useQuery({
    queryKey: ['expense', id],
    queryFn: () => api<ExpenseDetail>('GET', `/corp/expenses/${id}`),
    retry: false,
  });

  const done = () => {
    qc.invalidateQueries({ queryKey: ['expense', id] });
    qc.invalidateQueries({ queryKey: ['expenses'] });
    qc.invalidateQueries({ queryKey: ['approvals'] });
    qc.invalidateQueries({ queryKey: ['reimbursements'] });
  };

  const applyDecision = async (status: ExpenseStatus) => {
    const detailKey = ['expense', id];
    await Promise.all([
      qc.cancelQueries({ queryKey: detailKey }),
      qc.cancelQueries({ queryKey: ['approvals'] }),
    ]);
    qc.setQueryData<ExpenseDetail>(detailKey, (expense) => expense && ({
      ...expense,
      status,
      approvalStage: status === 'PENDING_FINANCE_APPROVAL' ? status : null,
      canDecide: false,
      canWaiveViolations: false,
      waitingFor: status === 'PENDING_FINANCE_APPROVAL' ? 'The finance team' : null,
      noEligibleApprover: false,
      canRetryManagerReceipt: false,
    }));
    qc.setQueryData<ApprovalQueuePage>(['approvals', 'pending'], (page) => {
      if (!page?.items.some((expense) => expense.id === id)) return page;
      return {
        ...page,
        items: page.items.filter((expense) => expense.id !== id),
        total: Math.max(0, page.total - 1),
      };
    });
    done();
    void qc.invalidateQueries({ queryKey: ['reports'] });
  };

  const submit = useMutation({
    mutationFn: () => api<{ status: ExpenseStatus }>('POST', `/corp/expenses/${id}/submit`),
    onSuccess: ({ status }) => status === 'APPROVED' ? applyDecision(status) : done(),
  });
  const { mutate: submitExpense } = submit;
  const attemptedReceipt = useRef<string | null>(null);
  const isPendingManagerReceipt = q.data?.canRetryManagerReceipt;
  useEffect(() => {
    if (!isPendingManagerReceipt || attemptedReceipt.current === id) return;
    attemptedReceipt.current = id;
    submitExpense();
  }, [id, isPendingManagerReceipt, submitExpense]);

  const recheck = useMutation({
    mutationFn: () => api<{ status: ExpenseStatus }>('POST', `/corp/expenses/${id}/recheck-approval`),
    onSuccess: ({ status }) => applyDecision(status),
  });

  const withdraw = useMutation({
    mutationFn: () => api('POST', `/corp/expenses/${id}/withdraw`),
    onSuccess: done,
  });

  const remove = useMutation({
    mutationFn: () => api('DELETE', `/corp/expenses/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['expenses'] });
      nav.goBack();
    },
  });

  if (q.isLoading) {
    return (
      <Screen>
        <Loading />
      </Screen>
    );
  }

  if (!q.data) {
    return (
      <Screen title="Expense">
        <Notice error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />
        <Btn label="Back" variant="ghost" onPress={() => nav.goBack()} />
      </Screen>
    );
  }

  const e = q.data;
  const managerStage = e.approvalStage === 'PENDING_MANAGER_APPROVAL';
  const mine = e.submitter.id === me.data?.organization?.memberId;
  const hasTax =
    e.taxTotalMinor != null ||
    e.taxCgstMinor != null ||
    e.taxSgstMinor != null ||
    e.taxIgstMinor != null;
  const taxSummary = [
    e.taxCgstMinor != null && `CGST ${inr(e.taxCgstMinor)}`,
    e.taxSgstMinor != null && `SGST ${inr(e.taxSgstMinor)}`,
    e.taxIgstMinor != null && `IGST ${inr(e.taxIgstMinor)}`,
    e.taxTotalMinor != null && `Total ${inr(e.taxTotalMinor)}`,
  ]
    .filter(Boolean)
    .join(' · ');

  const submitViolations =
    submit.error instanceof ApiError
      ? submit.error.data?.details?.violations
      : undefined;

  return (
    <Screen
      title={e.merchant}
      subtitle={`${dayLabel(e.expenseDate)}${mine ? '' : ` · submitted by ${e.submitter.name}`}`}
      action={
        <View className="items-end gap-1">
          {isPendingManagerReceipt && submit.isPending
            ? <Badge label="Checking receipt" tone="blue" />
            : <StatusBadge status={e.status} />}
          {e.status === 'APPROVED' && (
            <Badge
              label={
                e.reimbursement?.status === 'REIMBURSED'
                  ? 'Reimbursed'
                  : 'Awaiting payout'
              }
              tone={e.reimbursement?.status === 'REIMBURSED' ? 'teal' : 'amber'}
            />
          )}
        </View>
      }
      onRefresh={() => q.refetch()}
      refreshing={q.isRefetching}
    >
      <Notice error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />
      <Notice
        error={
          (submitViolations ? null : submit.error) ??
          withdraw.error ??
          remove.error
        }
      />

      {submitViolations && (
        <View className="rounded-xl border border-rose-200 bg-rose-50 p-3.5">
          <Text className="mb-2 text-xs font-semibold text-rose-800">
            This expense breaks a company rule and cannot be submitted:
          </Text>
          <ViolationList items={submitViolations} />
        </View>
      )}

      {mine && (
        <View className="gap-2.5">
          {e.status === 'NEEDS_CONFIRMATION' && (
            <Btn
              label="Review & confirm AI reading"
              icon={Send}
              onPress={() => nav.navigate('ConfirmExpense', { id: e.id })}
            />
          )}
          {(e.status === 'DRAFT' || e.status === 'NEEDS_CLARIFICATION') && (
            <Btn
              label={submit.isPending ? 'Submitting…' : 'Submit for approval'}
              icon={Send}
              disabled={submit.isPending}
              onPress={() => submit.mutate()}
            />
          )}
          <View className="flex-row flex-wrap gap-2.5">
            {EDITABLE_STATUSES.includes(e.status) && (
              <View className="flex-1">
                <Btn
                  label="Edit"
                  variant="ghost"
                  icon={Pencil}
                  onPress={() => nav.navigate('ExpenseForm', { id: e.id })}
                />
              </View>
            )}
            {e.status !== 'DRAFT' && EDITABLE_STATUSES.includes(e.status) && (
              <View className="flex-1">
                <Btn
                  label="Withdraw"
                  variant="ghost"
                  icon={Undo2}
                  disabled={withdraw.isPending}
                  onPress={() =>
                    Alert.alert(
                      'Withdraw expense?',
                      'This expense will no longer be reviewed.',
                      [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Withdraw',
                          style: 'destructive',
                          onPress: () => withdraw.mutate(),
                        },
                      ],
                    )
                  }
                />
              </View>
            )}
            {e.status === 'DRAFT' && (
              <View className="flex-1">
                <Btn
                  label="Delete draft"
                  variant="danger"
                  icon={Trash2}
                  disabled={remove.isPending}
                  onPress={() =>
                    Alert.alert(
                      'Delete draft?',
                      'This permanently deletes the draft.',
                      [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Delete',
                          style: 'destructive',
                          onPress: () => remove.mutate(),
                        },
                      ],
                    )
                  }
                />
              </View>
            )}
          </View>
        </View>
      )}

      {e.approvalStage && (
        <View className="gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5">
          <Text className="text-xs text-blue-900">
            {e.noEligibleApprover
              ? managerStage ? 'A finance admin needs to assign an active manager to review this expense.' : 'No eligible finance reviewer is currently available.'
              : e.waitingFor
                ? <>Waiting for <Text className="font-semibold">{e.waitingFor}</Text> to decide.</>
                : 'This expense is waiting for an eligible reviewer.'}
            {mine && me.data?.organization?.role === 'FINANCE_ADMIN' ? ' Finance admins cannot approve their own expenses.' : ''}
          </Text>
          {!managerStage && e.noEligibleApprover && mine && me.data?.organization?.role === 'FINANCE_ADMIN' && (
            <>
              <Text className="text-xs text-blue-900">Recheck whether this expense qualifies for automatic approval under company policy.</Text>
              <Notice error={recheck.error} />
              <Btn label={recheck.isPending ? 'Checking…' : 'Recheck approval'} variant="ghost" disabled={recheck.isPending} onPress={() => recheck.mutate()} />
            </>
          )}
        </View>
      )}

      {e.approvalStage && me.data?.organization?.role === 'FINANCE_ADMIN' && (
        <ReviewerPicker expense={e} onSaved={done} />
      )}
      {e.canDecide && <DecisionPanel expenseId={e.id} sendToFinance={managerStage && !e.receipts?.length} onDone={applyDecision} />}

      <Panel title="Details" icon={Receipt} tone="purple">
        <View className="divide-y divide-slate-100">
          <View className="flex-row items-center justify-between pb-2">
            <Text className="text-sm text-slate-500">Amount</Text>
            <Text className="text-xl font-bold text-slate-900">
              {inr(e.amountMinor)}
            </Text>
          </View>
          <DetailRow
            label="Date"
            value={dayLabel(e.expenseDate)}
          />
          <DetailRow
            label="Paid by"
            value={PAYMENT_LABEL[e.paymentMethod] ?? e.paymentMethod}
          />
          {e.glAccount && (
            <DetailRow
              label="Account"
              value={`${e.glAccount.code} ${e.glAccount.name}`}
            />
          )}
          <DetailRow label="Purpose" value={e.businessPurpose} />
          {e.projectRef ? <DetailRow label="Project" value={e.projectRef} /> : null}
          {e.supplierGstin ? (
            <DetailRow label="Supplier GSTIN" value={e.supplierGstin} mono />
          ) : null}
          {e.invoiceNumber ? (
            <DetailRow label="Invoice no." value={e.invoiceNumber} />
          ) : null}
          {hasTax ? <DetailRow label="Tax" value={taxSummary} /> : null}
          <DetailRow label="Submitted by" value={e.submitter.name} />
          <DetailRow
            label="Source"
            value={e.sourceChannel === 'APP' ? 'App' : e.sourceChannel}
          />
          {e.reference ? <DetailRow label="Reference" value={e.reference} /> : null}
          {e.status === 'APPROVED' && (
            <DetailRow
              label="Reimbursement"
              value={
                e.reimbursement?.status === 'REIMBURSED'
                  ? `Paid${e.reimbursement.reimbursedAt ? ` on ${dayLabel(e.reimbursement.reimbursedAt)}` : ''}${e.reimbursement.reference ? ` · Ref ${e.reimbursement.reference}` : ''}`
                  : 'Awaiting reimbursement'
              }
            />
          )}
        </View>
      </Panel>

      {(e.receipts?.length ?? 0) > 0 && (
        <Panel title="Receipt" icon={Paperclip} tone="slate">
          <View className="gap-4">
            {e.receipts!.map((r) => (
              <ReceiptPreview
                key={r.id}
                receiptId={r.id}
                mimeType={r.mimeType}
                sizeBytes={r.sizeBytes}
                pageCount={r.pageCount}
              />
            ))}
          </View>
        </Panel>
      )}

      {e.approvals.length > 0 && (
        <Panel title="Decisions" icon={Gavel} tone="blue">
          <View className="gap-3">
            {e.approvals.map((a, i) => (
              <View key={i}>
                <Text className="text-sm">
                  <Text className={`font-semibold ${DECISION_COLOR[a.decision]}`}>
                    {DECISION_TEXT[a.decision]}
                  </Text>
                  <Text className="text-slate-600"> by {a.decidedBy}</Text>
                </Text>
                <Text className="text-xs text-slate-400">
                  {new Date(a.decidedAt).toLocaleString('en-IN', {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </Text>
                {a.comment ? (
                  <Text className="mt-1 text-sm text-slate-700">“{a.comment}”</Text>
                ) : null}
              </View>
            ))}
          </View>
        </Panel>
      )}

      <DuplicateNotice d={e.duplicates} />

      <Panel title="Company rules" icon={ShieldCheck} tone="teal">
        {e.policyCheck.violations.length === 0 ? (
          <Text className="text-sm text-emerald-700">
            {e.policyCheck.preview
              ? 'No company rule is broken right now.'
              : 'No company rule was broken when this was submitted.'}
          </Text>
        ) : (
          <View className="gap-2">
            <Text className="text-xs text-slate-500">
              {e.policyCheck.preview
                ? 'A preview: the rules are checked again when you submit.'
                : 'Checked when this was submitted, against the rule versions shown.'}
            </Text>
            <ViolationList items={e.policyCheck.violations} action={(v) =>
              e.canWaiveViolations && v.id && !v.waivedAt && v.severity !== 'BLOCK'
                ? <WaiverForm id={v.id} onDone={done} />
                : null
            } />
          </View>
        )}
      </Panel>

      <Panel title="History" icon={History} tone="slate">
        <View className="gap-3">
          {e.timeline.map((t, i) => (
            <View key={i}>
              <Text className="text-sm font-medium text-slate-800">
                {ACTION_LABEL[t.action] ?? t.action}
              </Text>
              {timelineNote(t) ? <Text className="text-xs text-slate-600">{timelineNote(t)}</Text> : null}
              <Text className="text-xs text-slate-500">
                {t.actor} ·{' '}
                {new Date(t.at).toLocaleString('en-IN', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </Text>
            </View>
          ))}
        </View>
      </Panel>
    </Screen>
  );
}
