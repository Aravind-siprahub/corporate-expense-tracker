import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, Text, View } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { AlertTriangle, Copy, FileText, ShieldAlert, ShieldCheck } from 'lucide-react-native';
import { api, API_URL, getAuthToken } from './lib/api';
import { inr } from './lib/format';
import {
  SEVERITY_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
  type Duplicates,
  type ExpenseStatus,
  type PolicySeverity,
  type Violation,
} from './lib/types';
import { colors, type Tone } from './ui';

const BADGE_STYLE: Record<Tone, { box: string; text: string }> = {
  blue: { box: 'border-blue-200 bg-blue-50', text: 'text-blue-700' },
  green: { box: 'border-emerald-200 bg-emerald-50', text: 'text-emerald-700' },
  red: { box: 'border-rose-200 bg-rose-50', text: 'text-rose-700' },
  amber: { box: 'border-amber-200 bg-amber-50', text: 'text-amber-800' },
  purple: { box: 'border-violet-200 bg-violet-50', text: 'text-violet-700' },
  teal: { box: 'border-teal-200 bg-teal-50', text: 'text-teal-700' },
  slate: { box: 'border-slate-200 bg-slate-100', text: 'text-slate-600' },
};

export function Badge({ label, tone = 'slate' }: { label: string; tone?: Tone }) {
  const s = BADGE_STYLE[tone];
  return (
    <View className={`self-start rounded-full border px-2.5 py-0.5 ${s.box}`}>
      <Text className={`text-xs font-medium ${s.text}`}>{label}</Text>
    </View>
  );
}

export function StatusBadge({ status }: { status: ExpenseStatus }) {
  return <Badge label={STATUS_LABEL[status]} tone={STATUS_TONE[status]} />;
}

export const SEVERITY_TONE: Record<PolicySeverity, Tone> = {
  WARN: 'amber',
  REQUIRE_REVIEW: 'blue',
  BLOCK: 'red',
};

export function SeverityBadge({ severity, label }: { severity: PolicySeverity; label?: string }) {
  return <Badge label={label ?? SEVERITY_LABEL[severity]} tone={SEVERITY_TONE[severity]} />;
}

export function ViolationList({ items, action }: { items: Violation[]; action?: (v: Violation) => ReactNode }) {
  if (items.length === 0) return null;
  return (
    <View className="gap-2.5">
      {items.map((v, i) => {
        const isBlock = v.severity === 'BLOCK';
        const isReview = v.severity === 'REQUIRE_REVIEW';
        const Icon = isBlock ? ShieldAlert : isReview ? ShieldCheck : AlertTriangle;
        const iconColor = isBlock ? colors.danger : isReview ? colors.primary : colors.warn;
        return (
          <View
            key={v.id ?? `${v.code}-${i}`}
            className={`flex-row items-start gap-2.5 rounded-xl border p-3 ${
              isBlock
                ? 'border-rose-200 bg-rose-50'
                : isReview
                  ? 'border-blue-200 bg-blue-50'
                  : 'border-amber-200 bg-amber-50'
            }`}
          >
            <Icon size={16} color={iconColor} style={{ marginTop: 2 }} />
            <View className="min-w-0 flex-1">
              <View className="flex-row flex-wrap items-center justify-between gap-2">
                <Text className="text-xs font-semibold text-slate-800">
                  {v.policyName} <Text className="font-normal text-slate-400">(v{v.policyVersion})</Text>
                </Text>
                {v.waivedAt ? <Badge label="Waived" tone="slate" /> : <SeverityBadge severity={v.severity} />}
              </View>
              <Text className="mt-1 text-xs leading-5 text-slate-700">{v.message}</Text>
              {v.waivedAt && <Text className="mt-1 text-xs text-slate-700">Waiver reason: {v.waiverReason}</Text>}
              {action?.(v)}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/**
 * Displays a receipt image or PDF indicator loaded privately through the authenticated
 * `/corp/receipts/:id/file` endpoint using the current Bearer token header.
 */
export function ReceiptPreview({
  receiptId,
  mimeType,
  sizeBytes,
  pageCount,
}: {
  receiptId: string;
  mimeType: string;
  sizeBytes?: number;
  pageCount?: number;
}) {
  const isPdf = mimeType === 'application/pdf';
  const [localUri, setLocalUri] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  // The picture is private, so it is fetched with the login token into a local file, then shown from there.
  // (Handing the web address straight to <Image> left the preview blank when the header was not applied.)
  useEffect(() => {
    if (isPdf) return;
    let cancelled = false;
    const token = getAuthToken();
    const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
    FileSystem.downloadAsync(`${API_URL}/corp/receipts/${receiptId}/file`, `${FileSystem.cacheDirectory}receipt-${receiptId}.${ext}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    })
      .then((r) => {
        if (cancelled) return;
        if (r.status === 200) setLocalUri(r.uri);
        else setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [receiptId, mimeType, isPdf]);

  if (mimeType === 'application/pdf') {
    return (
      <View className="items-center justify-center rounded-xl border border-slate-200 bg-slate-50 p-6">
        <FileText size={32} color={colors.primary} />
        <Text className="mt-2 text-sm font-semibold text-slate-800">PDF Receipt attached</Text>
        <Text className="mt-0.5 text-xs text-slate-500">
          {sizeBytes ? `${(sizeBytes / 1024).toFixed(1)} KB` : 'PDF'}
          {pageCount && pageCount > 1 ? ` · ${pageCount} pages` : ''}
        </Text>
      </View>
    );
  }

  return (
    <View className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
      {localUri ? (
        <Image
          source={{ uri: localUri }}
          style={{ width: '100%', height: 240 }}
          resizeMode="contain"
          accessibilityLabel="Uploaded receipt"
          onError={() => setFailed(true)}
        />
      ) : failed ? (
        <View className="items-center justify-center p-6" style={{ height: 240 }}>
          <AlertTriangle size={24} color={colors.warn} />
          <Text className="mt-2 text-center text-sm font-semibold text-slate-800">Preview not available</Text>
          <Text className="mt-0.5 text-center text-xs text-slate-500">The receipt is saved. Try again in a moment.</Text>
        </View>
      ) : (
        <View className="items-center justify-center" style={{ height: 240 }}>
          <ActivityIndicator color={colors.primary} />
        </View>
      )}
      {sizeBytes != null && (
        <View className="border-t border-slate-200/70 bg-white px-3 py-2">
          <Text className="text-xs text-slate-500">
            {mimeType} · {(sizeBytes / 1024).toFixed(1)} KB
          </Text>
        </View>
      )}
    </View>
  );
}

const DUPLICATE_REASON: Record<string, string> = {
  SAME_FILE: 'the same receipt file',
  SAME_INVOICE: 'the same supplier invoice number',
  SAME_DETAILS: 'the same merchant, amount and date',
};

/**
 * A warning when this expense may already have been claimed. It informs; the company rules decide whether it blocks.
 * For your own earlier copy that is still unconfirmed you can delete that copy, or choose "Keep both" to hide the warning.
 */
export function DuplicateNotice({ d, onChanged }: { d?: Duplicates; onChanged?: () => void }) {
  const [hidden, setHidden] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!d) return null;
  const items = d.items.filter((x) => !hidden.includes(x.expenseId));
  if (items.length === 0 && (d.hiddenCount === 0 || hidden.length > 0)) return null;

  const remove = (id: string) =>
    Alert.alert('Delete duplicate expense?', 'This deletes the unconfirmed copy. Its receipt stays saved.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          setBusy(id);
          setError(null);
          try {
            await api('DELETE', `/corp/expenses/${id}`);
            setHidden((h) => [...h, id]);
            onChanged?.();
          } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not delete it.');
          } finally {
            setBusy(null);
          }
        },
      },
    ]);

  return (
    <View className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3.5">
      <View className="flex-row items-center gap-2">
        <Copy size={16} color={colors.warn} />
        <Text className="text-sm font-semibold text-amber-900">This may already have been claimed</Text>
      </View>
      {items.map((x) => (
        <View key={x.expenseId} className="mt-1.5">
          <Text className="text-xs text-amber-900">
            {x.sameSubmitter ? 'You already have' : 'There is already'} an expense with {DUPLICATE_REASON[x.reason]}: {x.merchant}, {inr(x.amountMinor)}, {x.expenseDate}
          </Text>
          {x.sameSubmitter && (
            <View className="mt-1.5 flex-row gap-2">
              {x.status === 'NEEDS_CONFIRMATION' && (
                <Pressable disabled={busy === x.expenseId} onPress={() => remove(x.expenseId)} className="rounded-lg border border-rose-300 bg-white px-3 py-1.5">
                  <Text className="text-xs font-semibold text-rose-700">{busy === x.expenseId ? 'Deleting…' : 'Delete that copy'}</Text>
                </Pressable>
              )}
              <Pressable onPress={() => setHidden((h) => [...h, x.expenseId])} className="rounded-lg border border-amber-300 bg-white px-3 py-1.5">
                <Text className="text-xs font-semibold text-amber-900">Keep both</Text>
              </Pressable>
            </View>
          )}
        </View>
      ))}
      {error && <Text className="mt-1.5 text-xs text-rose-700">{error}</Text>}
      {d.hiddenCount > 0 && (
        <Text className="mt-1.5 text-xs text-amber-900">
          {d.hiddenCount === 1 ? 'Someone else has' : `${d.hiddenCount} other expenses from colleagues have`} a matching claim. Their details are private.
        </Text>
      )}
    </View>
  );
}
