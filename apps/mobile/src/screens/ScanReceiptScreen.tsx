import { useState } from 'react';
import { ActivityIndicator, Alert, Linking, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { File } from 'expo-file-system';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Camera,
  FileUp,
  Image as ImageIcon,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react-native';
import { ApiError, api, apiUpload } from '../lib/api';
import type {
  ExpenseDetail,
  ExpenseRow,
  ExtractionResponse,
  UploadReceiptResponse,
} from '../lib/types';
import { DuplicateNotice, ReceiptPreview, ViolationList } from '../CorpWidgets';
import { describeFlag, isHiddenFlag } from '../lib/flags';
import {
  CorporateExpenseForm,
  LOW_CONFIDENCE_THRESHOLD,
  type ExpenseValues,
} from './ExpenseFormScreen';
import {
  Btn,
  Loading,
  Notice,
  Panel,
  Screen,
  colors,
  useMe,
} from '../ui';

const FLAG_TEXT: Record<string, string> = {
  PROMPT_INJECTION:
    'This receipt contained suspicious instructions. They were ignored and flagged.',
  INVALID_GSTIN:
    'The GSTIN on the receipt failed the checksum check and was cleared. Please verify it.',
  TAX_MISMATCH:
    'The tax figures on the receipt did not add up and were cleared.',
  FUTURE_DATE:
    'The date read from the receipt was in the future and was cleared.',
  INVALID_AMOUNT:
    'The amount read from the receipt was invalid and was cleared.',
  LOW_CONFIDENCE:
    'Parts of this receipt were unclear. Please verify the highlighted fields.',
};

export function ScanReceiptScreen() {
  const nav = useNavigation<any>();
  const qc = useQueryClient();
  const isManager = useMe().data?.organization?.role === 'MANAGER';
  const [extraction, setExtraction] = useState<ExtractionResponse | null>(null);
  const [uploadError, setUploadError] = useState<unknown>(null);
  const [cameraBlocked, setCameraBlocked] = useState(false);
  const [busyStage, setBusyStage] = useState<'idle' | 'uploading' | 'extracting'>('idle');
  const openExpense = (expense: ExpenseRow) => {
    void qc.invalidateQueries({ queryKey: ['expenses'] });
    if (expense.status === 'APPROVED') {
      void qc.invalidateQueries({ queryKey: ['reimbursements'] });
      void qc.invalidateQueries({ queryKey: ['reports'] });
      void qc.invalidateQueries({ queryKey: ['notifications'] });
    }
    nav.replace(expense.status === 'NEEDS_CONFIRMATION' ? 'ConfirmExpense' : 'ExpenseDetail', { id: expense.id });
  };

  const uploadFormData = async (fd: FormData) => {
    setUploadError(null);
    setBusyStage('uploading');
    try {
      const uploaded = await apiUpload<UploadReceiptResponse>('/corp/receipts', fd);
      setBusyStage('extracting');
      const ext = await api<ExtractionResponse>(
        'GET',
        `/corp/receipts/${uploaded.id}/extraction`,
      );
      // A readable receipt can be saved immediately. Missing details can be entered below.
      const f = ext.fields;
      if (ext.status === 'DONE' && f?.amountMinor && f.merchant && f.expenseDate && (f.paymentMethod || isManager)) {
        try {
          const created = await api<ExpenseRow>(
            'POST',
            '/corp/expenses/from-receipt',
            { receiptId: ext.id },
          );
          openExpense(created);
          return;
        } catch (error) {
          if (!(error instanceof ApiError) || error.status !== 400) throw error;
        }
      }
      setExtraction(ext);
    } catch (err) {
      setUploadError(err);
    } finally {
      setBusyStage('idle');
    }
  };

  const MAX_BYTES = 10 * 1024 * 1024;

  /** Uploads a real file the user picked or photographed. Nothing is ever made up here. */
  const uploadFile = async (uri: string, name: string, type: string, sizeBytes?: number | null) => {
    if (sizeBytes != null && sizeBytes > MAX_BYTES) {
      setUploadError(new Error('That file is larger than 10 MB. Take a smaller photo or choose another file.'));
      return;
    }
    // Phones sometimes report a PDF as a generic type; the server checks the real bytes anyway.
    const mime = type && type !== 'application/octet-stream' ? type : /\.pdf$/i.test(name) ? 'application/pdf' : type;
    // Read the picked file's bytes. The current file API is tried first; the older base64 reader is the fallback.
    // (Expo's fetch only accepts bytes or a Blob in a form, never a bare { uri }.)
    let bytes: Uint8Array | null = null;
    try {
      bytes = new Uint8Array(await new File(uri).arrayBuffer());
    } catch (e) {
      if (__DEV__) console.warn('[upload] File.arrayBuffer failed, trying the base64 reader:', String(e));
      try {
        const raw = atob(await FileSystem.readAsStringAsync(uri, { encoding: 'base64' }));
        bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      } catch (e2) {
        if (__DEV__) console.warn('[upload] base64 reader failed too:', String(e2));
        // Last resort: copy the file into the app's own storage first, then read the copy.
        try {
          const copy = `${FileSystem.cacheDirectory}upload-${Date.now()}-${name.replace(/[^\w.-]/g, '_')}`;
          await FileSystem.copyAsync({ from: uri, to: copy });
          const raw = atob(await FileSystem.readAsStringAsync(copy, { encoding: 'base64' }));
          bytes = new Uint8Array(raw.length);
          for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
          void FileSystem.deleteAsync(copy, { idempotent: true });
        } catch (e3) {
          if (__DEV__) console.warn('[upload] copying the file failed too:', String(e3));
        }
      }
    }
    if (!bytes || bytes.length === 0) {
      setUploadError(new Error('That file could not be read. Please try another photo or file.'));
      return;
    }
    const data = bytes;
    const fd = new FormData();
    fd.append('file', { name, type: mime, bytes: async () => data } as unknown as Blob);
    await uploadFormData(fd);
  };

  const takePhoto = async () => {
    setUploadError(null);
    setCameraBlocked(false);
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        setUploadError(
          new Error(
            perm.canAskAgain
              ? 'Camera access is needed to photograph a receipt. Tap Take photo again and choose Allow.'
              : 'Camera access is switched off for this app. Turn it on in your phone settings, then try again.',
          ),
        );
        setCameraBlocked(!perm.canAskAgain);
        return;
      }
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.85 });
      if (result.canceled || !result.assets?.[0]) return;
      await uploadFile(result.assets[0].uri, result.assets[0].fileName ?? 'receipt.jpg', result.assets[0].mimeType ?? 'image/jpeg', result.assets[0].fileSize);
    } catch {
      setUploadError(new Error('The camera could not be opened. Please try again, or choose a photo from your gallery.'));
    }
  };

  const chooseFromGallery = async () => {
    setUploadError(null);
    setCameraBlocked(false);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85 });
      if (result.canceled || !result.assets?.[0]) return;
      await uploadFile(result.assets[0].uri, result.assets[0].fileName ?? 'receipt.jpg', result.assets[0].mimeType ?? 'image/jpeg', result.assets[0].fileSize);
    } catch {
      setUploadError(new Error('The gallery could not be opened. Please try again.'));
    }
  };

  const chooseFile = async () => {
    setUploadError(null);
    setCameraBlocked(false);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
        // Keep the original (content://) location: Android refuses to read the picker's own cache copy in some setups.
        copyToCacheDirectory: false,
      });
      if (result.canceled || !result.assets?.[0]) return;
      await uploadFile(result.assets[0].uri, result.assets[0].name, result.assets[0].mimeType ?? 'application/octet-stream', result.assets[0].size);
    } catch {
      setUploadError(new Error('That file could not be opened. Please try another one.'));
    }
  };

  const rerun = useMutation({
    mutationFn: async (receiptId: string) => {
      await api('POST', `/corp/receipts/${receiptId}/extract`);
      return api<ExtractionResponse>('GET', `/corp/receipts/${receiptId}/extraction`);
    },
    onSuccess: (ext) => setExtraction(ext),
  });

  const saveFromReceipt = useMutation({
    mutationFn: async (v: ExpenseValues) => {
      const receiptId = extraction!.id;
      try {
        return await api<ExpenseRow>('POST', '/corp/expenses/from-receipt', { receiptId, ...v });
      } catch (error) {
        // The first save may have committed before the phone received the response.
        if (isManager || !(error instanceof ApiError) || error.status !== 409) throw error;
        const receipt = await api<ExtractionResponse>('GET', `/corp/receipts/${receiptId}/extraction`);
        if (!receipt.expenseId) throw error;
        return api<ExpenseDetail>('GET', `/corp/expenses/${receipt.expenseId}`);
      }
    },
    onSuccess: openExpense,
  });

  const initialExpense: Partial<ExpenseRow> | undefined = extraction
    ? {
        merchant: extraction.fields?.merchant ?? '',
        expenseDate: extraction.fields?.expenseDate ?? '',
        amountMinor: extraction.fields?.amountMinor ?? undefined,
        paymentMethod: extraction.fields?.paymentMethod ?? '',
        glAccountId: extraction.suggestedAccount?.id ?? null,
        businessPurpose: extraction.fields?.merchant
          ? `Receipt from ${extraction.fields.merchant}`
          : '',
        supplierGstin: extraction.fields?.supplierGstin ?? null,
        invoiceNumber: extraction.fields?.invoiceNumber ?? null,
        taxCgstMinor: extraction.fields?.taxCgstMinor ?? null,
        taxSgstMinor: extraction.fields?.taxSgstMinor ?? null,
        taxIgstMinor: extraction.fields?.taxIgstMinor ?? null,
        taxTotalMinor: extraction.fields?.taxTotalMinor ?? null,
      }
    : undefined;

  const failedOrUnreadable =
    extraction != null &&
    (extraction.status === 'FAILED' ||
      (!extraction.fields?.merchant && !extraction.fields?.amountMinor));

  return (
    <Screen
      title="Scan receipt"
      subtitle="Photograph or upload a receipt. Only what is printed on it is filled in."
    >
      {!extraction ? (
        <Panel title="Upload receipt" icon={Camera} tone="purple">
          <View className="gap-4">
            <Notice error={uploadError} />
            {cameraBlocked && <Btn label="Open Settings" variant="ghost" onPress={() => {
              void Linking.openSettings().catch(() => setUploadError(new Error('Open your phone settings and allow camera access for Expense Tracker.')));
            }} />}
            {busyStage !== 'idle' ? (
              <View className="items-center py-10">
                <ActivityIndicator size="large" color={colors.primary} />
                <Text className="mt-3 text-sm font-semibold text-slate-800">
                  {busyStage === 'uploading'
                    ? 'Uploading receipt…'
                    : 'Reading receipt details with AI…'}
                </Text>
                <Text className="mt-1 text-xs text-slate-500">
                  This usually takes a few seconds.
                </Text>
              </View>
            ) : (
              <>
                <View className="items-center rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-5">
                  <FileUp size={32} color={colors.primary} />
                  <Text className="mt-2 text-center text-sm font-semibold text-slate-800">
                    Photograph or attach your receipt
                  </Text>
                  <Text className="mt-1 text-center text-xs text-slate-500">
                    JPEG, PNG, WebP or PDF (up to 10 MB, max 5 pages). Details are read from your receipt only.
                  </Text>
                </View>

                <View className="gap-2.5">
                  <Btn label="Take photo" icon={Camera} onPress={() => void takePhoto()} />
                  <Btn label="Choose from gallery" variant="ghost" icon={ImageIcon} onPress={() => void chooseFromGallery()} />
                  <Btn label="Upload PDF or file" variant="ghost" icon={FileUp} onPress={() => void chooseFile()} />
                </View>
              </>
            )}
          </View>
        </Panel>
      ) : (
        <View className="gap-4">
          <Panel
            title="Attached receipt"
            icon={Camera}
            tone="slate"
            action={
              <Btn
                label="Re-read"
                variant="ghost"
                icon={RefreshCw}
                disabled={rerun.isPending}
                onPress={() => rerun.mutate(extraction.id)}
              />
            }
          >
            <ReceiptPreview
              receiptId={extraction.id}
              mimeType={extraction.mimeType}
              sizeBytes={extraction.sizeBytes}
              pageCount={extraction.pageCount}
            />
            <View className="mt-3">
              <Btn
                label="Upload another receipt"
                variant="ghost"
                onPress={() => {
                  setExtraction(null);
                  setUploadError(null);
                }}
              />
            </View>
          </Panel>

          {failedOrUnreadable && (
            <View className="flex-row items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5">
              <AlertTriangle size={18} color={colors.warn} />
              <View className="min-w-0 flex-1">
                <Text className="text-sm font-semibold text-amber-900">
                  Could not read this receipt, please fill it in
                </Text>
                <Text className="mt-0.5 text-xs text-amber-800">
                  {extraction.message ??
                    (extraction.flags?.includes('UNREADABLE')
                      ? 'This photo is too blurry or dark to read. Your receipt is saved. Upload a clearer photo, or enter the details below by hand.'
                      : 'Your receipt is attached and saved. Please enter the details below by hand.')}
                </Text>
              </View>
            </View>
          )}

          {extraction.flags.filter((f) => !isHiddenFlag(f)).map((f) => (
            <View
              key={f}
              className={`flex-row items-start gap-2.5 rounded-xl border p-3 ${
                f === 'PROMPT_INJECTION'
                  ? 'border-rose-300 bg-rose-50'
                  : 'border-amber-200 bg-amber-50'
              }`}
            >
              <ShieldAlert
                size={16}
                color={f === 'PROMPT_INJECTION' ? colors.danger : colors.warn}
              />
              <Text className="flex-1 text-xs text-slate-800">
                <Text className="font-mono font-semibold">{f}</Text>:{' '}
                {describeFlag(f, extraction.flags, FLAG_TEXT, 'Please review this field carefully.')}
              </Text>
            </View>
          ))}

          <Panel title="Review extracted details" icon={Sparkles} tone="purple">
            <Text className="mb-3 text-xs text-slate-500">
              Next you will confirm the details. Nothing is sent for approval until you do.
            </Text>
            <CorporateExpenseForm
              initial={initialExpense}
              fieldConfidence={extraction.fieldConfidence}
              suggestedAccountNote={
                extraction.suggestedAccount
                  ? `Suggested account: ${extraction.suggestedAccount.code} ${extraction.suggestedAccount.name} — ${extraction.suggestedAccount.reason}`
                  : null
              }
              allowDraft={false}
              submitLabel={isManager ? 'Save receipt' : 'Save for confirmation'}
              busy={saveFromReceipt.isPending}
              error={saveFromReceipt.error ?? rerun.error}
              onSave={(values) => saveFromReceipt.mutate(values)}
              onCancel={() => nav.goBack()}
            />
          </Panel>
        </View>
      )}
    </Screen>
  );
}

export function ConfirmExpenseScreen() {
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

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['expense', id] });
    qc.invalidateQueries({ queryKey: ['expenses'] });
    qc.invalidateQueries({ queryKey: ['approvals'] });
  };

  const save = useMutation({
    mutationFn: async (v: { values: ExpenseValues; submit: boolean }) => {
      await api('PATCH', `/corp/expenses/${id}`, v.values);
      if (!v.submit) return null;
      return api<ExpenseRow>('POST', `/corp/expenses/${id}/submit`);
    },
    onSuccess: async (submitted) => {
      if (submitted) {
        const key = ['expense', id];
        await qc.cancelQueries({ queryKey: key });
        qc.setQueryData<ExpenseDetail>(key, (current) => current && ({ ...current, ...submitted }));
        void qc.invalidateQueries({ queryKey: ['reimbursements'] });
        void qc.invalidateQueries({ queryKey: ['reports'] });
      }
      refresh();
      if (submitted) nav.replace('ExpenseDetail', { id });
    },
    onError: refresh,
  });

  const discard = useMutation({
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

  const e = q.data;
  if (q.error || !e) {
    return (
      <Screen title="Confirm expense">
        <Notice error={q.error} />
        <Btn label="Back" variant="ghost" onPress={() => nav.goBack()} />
      </Screen>
    );
  }

  const mine = e.submitter.id === me.data?.organization?.memberId;
  if (!mine || e.status !== 'NEEDS_CONFIRMATION') {
    return (
      <Screen title="Confirm expense">
        <Text className="text-sm text-slate-600">
          This expense has already been confirmed or is not waiting for confirmation.
        </Text>
        <Btn
          label="View expense"
          onPress={() => nav.replace('ExpenseDetail', { id: e.id })}
        />
      </Screen>
    );
  }

  const ai = e.aiExtractedJson ?? {};
  const flags = ai.flags ?? [];
  const conf = e.fieldConfidence ?? {};
  const lowCount = [
    'merchant',
    'expenseDate',
    'amountMinor',
    'supplierGstin',
    'invoiceNumber',
  ].filter((k) => conf[k] !== undefined && conf[k] < LOW_CONFIDENCE_THRESHOLD).length;
  const receipt = e.receipts?.[0];
  const placeholderPurpose = e.businessPurpose.startsWith('Receipt from ');
  const violationError =
    save.error instanceof ApiError
      ? save.error.data?.details?.violations
      : undefined;

  return (
    <Screen
      title="Confirm your expense"
      subtitle="We read this from your receipt. Check it against the image, fix anything wrong, then confirm."
    >
      <Panel title="Your receipt" icon={Camera} tone="slate">
        {receipt ? (
          <ReceiptPreview
            receiptId={receipt.id}
            mimeType={receipt.mimeType}
            sizeBytes={receipt.sizeBytes}
            pageCount={receipt.pageCount}
          />
        ) : (
          <Text className="text-sm text-slate-500">No receipt attached.</Text>
        )}
        {e.aiConfidence != null && (
          <Text className="mt-2 text-xs text-slate-500">
            AI confidence: {Math.round(e.aiConfidence * 100)}%
          </Text>
        )}
      </Panel>

      {flags.filter((f) => !isHiddenFlag(f)).map((f) => (
        <View
          key={f}
          className={`flex-row items-start gap-2.5 rounded-xl border p-3 ${
            f === 'PROMPT_INJECTION'
              ? 'border-rose-300 bg-rose-50'
              : 'border-amber-200 bg-amber-50'
          }`}
        >
          <ShieldAlert
            size={16}
            color={f === 'PROMPT_INJECTION' ? colors.danger : colors.warn}
          />
          <Text className="flex-1 text-xs text-slate-800">
            {describeFlag(f, flags, FLAG_TEXT, 'Please review this carefully.')}
          </Text>
        </View>
      ))}

      {lowCount > 0 && (
        <View className="flex-row items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3">
          <AlertTriangle size={16} color={colors.warn} />
          <Text className="flex-1 text-xs text-amber-900">
            {lowCount} {lowCount === 1 ? 'field is' : 'fields are'} marked{' '}
            <Text className="font-semibold">Check</Text>. The AI was not sure about{' '}
            {lowCount === 1 ? 'it' : 'them'}.
          </Text>
        </View>
      )}

      <Panel title="Review the details" icon={Sparkles} tone="purple">
        {me.data?.organization?.role === 'EMPLOYEE' && (
          <Text className="mb-3 text-sm text-slate-600">
            Confirm the receipt details to send this expense to your assigned manager for approval.
          </Text>
        )}
        {me.data?.organization?.role === 'MANAGER' && (
          <Text className="mb-3 text-sm text-slate-600">
            Your receipt is approved automatically after you confirm the details and it passes submission checks. Finance receives a notification.
          </Text>
        )}
        {me.data?.organization?.role === 'FINANCE_ADMIN' && (
          <Text className="mb-3 text-sm text-slate-600">
            Company rules decide whether this expense is approved automatically or needs review.
            If it needs review, another eligible approver must decide.
          </Text>
        )}
        {violationError && (
          <View className="mb-4">
            <Text className="mb-2 text-xs font-semibold text-rose-800">
              This could not be submitted yet. Fix it below and confirm again:
            </Text>
            <ViolationList items={violationError} />
          </View>
        )}
        <CorporateExpenseForm
          initial={e}
          fieldConfidence={e.fieldConfidence}
          suggestedAccountNote={
            ai.suggestedAccount
              ? `Suggested from the receipt: ${ai.suggestedAccount.code}. ${ai.suggestedAccount.reason}`
              : null
          }
          hints={{
            purpose: placeholderPurpose
              ? 'A receipt does not say why you spent the money. Please write the business purpose.'
              : undefined,
            paidBy: 'This is not on most receipts. Please check how you paid.',
          }}
          allowDraft
          submitLabel="Confirm and submit expense"
          secondaryLabel="Save changes"
          busy={save.isPending}
          error={violationError ? null : save.error}
          onSave={(values, submit) => save.mutate({ values, submit })}
          onCancel={() => nav.replace('ExpenseDetail', { id: e.id })}
        />

        <View className="mt-4 border-t border-slate-100 pt-4">
          <Notice error={discard.error} />
          <Btn
            label="Discard this expense"
            variant="danger"
            icon={Trash2}
            disabled={discard.isPending}
            onPress={() =>
              Alert.alert(
                'Discard expense',
                'Discard this expense? The receipt stays saved, and you can start again from it.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Discard',
                    style: 'destructive',
                    onPress: () => discard.mutate(),
                  },
                ],
              )
            }
          />
        </View>
      </Panel>

      <DuplicateNotice d={e.duplicates} onChanged={refresh} />

      <Panel title="Company rules" icon={ShieldCheck} tone="teal">
        {e.policyCheck.violations.length === 0 ? (
          <Text className="text-sm text-emerald-700">
            No company rule is broken right now.
          </Text>
        ) : (
          <View className="gap-2">
            <Text className="text-xs text-slate-500">
              A preview: the rules are checked again when you confirm.
            </Text>
            <ViolationList items={e.policyCheck.violations} />
          </View>
        )}
      </Panel>
    </Screen>
  );
}
