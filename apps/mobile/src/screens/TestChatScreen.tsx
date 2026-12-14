import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CheckCheck, FileText, FileUp, FlaskConical, Image as ImageIcon, RotateCcw, Send } from 'lucide-react-native';
import { api } from '../lib/api';
import { colors } from '../ui';

interface Choice {
  id: string;
  title: string;
  description?: string;
}
interface ChatMessage {
  id: string;
  direction: 'IN' | 'OUT';
  kind: 'text' | 'buttons' | 'list' | 'file';
  createdAt: string;
  text?: string | null;
  filename?: string | null;
  buttons?: Choice[];
  buttonLabel?: string;
  rows?: Choice[];
}
interface ChatState {
  label: string;
  messages: ChatMessage[];
}
interface Status {
  enabled: boolean;
  label: string;
}
/** What the person just sent, shown straight away while the system reads it. */
interface Pending {
  text?: string;
  filename?: string;
  preview?: string;
  receipt: boolean;
}

const MAX_BYTES = 10 * 1024 * 1024;
const WA_BG = '#efeae2';
const WA_OUT = '#d9fdd3';
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const isPdfName = (name?: string | null) => /\.pdf$/i.test(name ?? '');

/**
 * A WhatsApp-style TEST chat for development and authorised demos. It runs the same expense pipeline as WhatsApp, but
 * the answers appear here instead of being sent through Meta. Every message is a simulated test message.
 */
export function TestChatScreen() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['sim-status'], queryFn: () => api<Status>('GET', '/corp/simulator/status'), retry: false });
  const enabled = status.data?.enabled === true;
  const chat = useQuery({
    queryKey: ['sim-chat'],
    queryFn: () => api<ChatState>('GET', '/corp/simulator/messages'),
    enabled,
    // Notices from other people (a manager's decision) arrive in the background.
    refetchInterval: 3000,
  });
  const [text, setText] = useState('');
  const [openList, setOpenList] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  // Previews of the receipts sent in this session, by order of sending (the server keeps no picture here).
  const [previews, setPreviews] = useState<{ uri: string; pdf: boolean }[]>([]);
  const scroller = useRef<ScrollViewInstance>(null);

  const send = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<ChatState>('POST', '/corp/simulator/send', body),
    onSuccess: (data) => {
      qc.setQueryData(['sim-chat'], data);
      // The same expense shows everywhere else in the app.
      qc.invalidateQueries({ queryKey: ['expenses'] });
      qc.invalidateQueries({ queryKey: ['approvals'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onSettled: () => setPending(null),
  });
  const reset = useMutation({
    mutationFn: () => api<ChatState>('POST', '/corp/simulator/reset'),
    onSuccess: (data) => {
      setPreviews([]);
      qc.setQueryData(['sim-chat'], data);
    },
  });

  const count = (chat.data?.messages.length ?? 0) + (pending ? 2 : 0);
  useEffect(() => {
    const t = setTimeout(() => scroller.current?.scrollToEnd({ animated: true }), 80);
    return () => clearTimeout(t);
  }, [count, openList]);

  if (status.isLoading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.page }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  if (!enabled) {
    return (
      <View style={{ flex: 1, padding: 24, backgroundColor: colors.page }}>
        <Text style={{ fontSize: 16, color: colors.text2 }}>The test chat only exists in development and authorised demo environments.</Text>
      </View>
    );
  }

  const submit = () => {
    const t = text.trim();
    if (!t || send.isPending) return;
    setText('');
    setPending({ text: t, receipt: false });
    send.mutate({ text: t });
  };

  /** Sends a real file the person picked or photographed. */
  const sendFile = async (uri: string, name: string, mimeType: string, size?: number | null) => {
    setFileError(null);
    if (size != null && size > MAX_BYTES) {
      setFileError('That file is larger than 10 MB. Take a smaller photo or choose another file.');
      return;
    }
    const pdf = mimeType === 'application/pdf' || isPdfName(name);
    try {
      const base64 = await FileSystem.readAsStringAsync(uri, { encoding: 'base64' });
      setPreviews((p) => [...p, { uri: pdf ? '' : uri, pdf }]);
      setPending({ filename: name, preview: pdf ? undefined : uri, receipt: true });
      send.mutate({ fileBase64: base64, filename: name, mimeType });
    } catch {
      setFileError('That file could not be read. Please try another photo or file.');
    }
  };

  const takePhoto = async () => {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Camera access needed', 'Allow camera access in your phone settings to photograph a receipt.');
        return;
      }
      const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.85 });
      if (r.canceled || !r.assets[0]) return;
      const a = r.assets[0];
      await sendFile(a.uri, a.fileName ?? 'receipt.jpg', a.mimeType ?? 'image/jpeg', a.fileSize);
    } catch {
      setFileError('The camera could not be opened.');
    }
  };
  const pickPhoto = async () => {
    try {
      const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85 });
      if (r.canceled || !r.assets[0]) return;
      const a = r.assets[0];
      await sendFile(a.uri, a.fileName ?? 'receipt.jpg', a.mimeType ?? 'image/jpeg', a.fileSize);
    } catch {
      setFileError('The gallery could not be opened.');
    }
  };
  const pickPdf = async () => {
    try {
      const r = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/*'], copyToCacheDirectory: true });
      if (r.canceled || !r.assets[0]) return;
      const a = r.assets[0];
      await sendFile(a.uri, a.name, a.mimeType ?? 'application/pdf', a.size);
    } catch {
      setFileError('The file picker could not be opened.');
    }
  };

  const tap = (c: Choice) => {
    setOpenList(null);
    setPending({ text: c.title, receipt: false });
    send.mutate({ reply: { id: c.id, title: c.title } });
  };

  const messages = chat.data?.messages ?? [];
  const label = chat.data?.label ?? status.data?.label ?? '';
  // The nth file the person sent gets the nth preview, so a picture stays visible after the answer arrives.
  const previewById = new Map<string, { uri: string; pdf: boolean }>();
  // Matched from the end: files sent before this session (after a reload) have no preview and must not take a newer one.
  const sentFiles = messages.filter((m) => m.kind === 'file' && m.direction === 'IN');
  sentFiles.forEach((m, i) => {
    const p = previews[i - (sentFiles.length - previews.length)];
    if (p) previewById.set(m.id, p);
  });
  const busy = send.isPending;
  const error = send.error ?? chat.error;

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.page }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View
        accessibilityRole="alert"
        style={{ flexDirection: 'row', gap: 8, margin: 10, marginBottom: 6, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: '#fcd34d', backgroundColor: '#fffbeb' }}
      >
        <FlaskConical size={16} color="#92400e" />
        <Text style={{ flex: 1, fontSize: 12, color: '#78350f' }}>
          <Text style={{ fontWeight: '700' }}>Simulation – Test environment. </Text>
          {label}. Nothing here is delivered by WhatsApp.
        </Text>
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.primaryDark, paddingHorizontal: 12, paddingVertical: 8, marginHorizontal: 10, borderTopLeftRadius: 14, borderTopRightRadius: 14 }}>
        <View style={{ height: 32, width: 32, borderRadius: 16, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' }}>
          <FlaskConical size={16} color={colors.primaryDark} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: '#fff', fontWeight: '600', fontSize: 14 }}>Expense Tracker</Text>
          <Text style={{ color: 'rgba(255,255,255,0.8)', fontSize: 11 }}>Simulated chat · test messages only</Text>
        </View>
        <Pressable accessibilityLabel="Start over" disabled={reset.isPending} onPress={() => reset.mutate()} hitSlop={10}>
          <RotateCcw size={18} color="#fff" />
        </Pressable>
      </View>

      <ScrollView ref={scroller} style={{ flex: 1, backgroundColor: WA_BG, marginHorizontal: 10 }} contentContainerStyle={{ padding: 10, gap: 10 }} keyboardShouldPersistTaps="handled">
        {chat.isLoading && <ActivityIndicator color={colors.primary} />}
        {!chat.isLoading && messages.length === 0 && !pending && (
          <Text style={{ textAlign: 'center', color: colors.muted, fontSize: 13, paddingTop: 40 }}>
            Attach a receipt photo or PDF, or describe an expense, to start. No command is needed.
          </Text>
        )}
        {messages.map((m) => (
          <Bubble key={m.id} m={m} preview={previewById.get(m.id)} busy={busy} onTap={tap} listOpen={openList === m.id} onToggleList={() => setOpenList(openList === m.id ? null : m.id)} />
        ))}
        {pending && (
          <>
            <View style={{ alignItems: 'flex-end' }}>
              <View style={{ maxWidth: '85%', backgroundColor: WA_OUT, borderRadius: 14, padding: 8 }}>
                {pending.preview ? <Image source={{ uri: pending.preview }} style={{ width: 200, height: 220, borderRadius: 8, marginBottom: 4 }} resizeMode="cover" /> : null}
                {pending.receipt && !pending.preview ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <FileText size={16} color={colors.text} />
                    <Text style={{ fontWeight: '600', color: colors.text }}>{pending.filename}</Text>
                  </View>
                ) : null}
                {pending.text ? <Text style={{ color: colors.text }}>{pending.text}</Text> : null}
                <Text style={{ fontSize: 10, color: colors.faint, textAlign: 'right', marginTop: 4 }}>Sending…</Text>
              </View>
            </View>
            <View style={{ alignItems: 'flex-start' }} accessibilityLabel="Processing">
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#fff', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8 }}>
                <ActivityIndicator size="small" color={colors.muted} />
                <Text style={{ fontSize: 12, color: colors.muted }}>{pending.receipt ? 'Reading your receipt…' : 'Working on it…'}</Text>
              </View>
            </View>
          </>
        )}
      </ScrollView>

      {(error || fileError) && (
        <Text style={{ marginHorizontal: 10, marginTop: 6, color: colors.danger, fontSize: 12 }}>
          {fileError ?? (error instanceof Error ? error.message : 'Something went wrong')}
        </Text>
      )}

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#f8fafc', borderWidth: 1, borderColor: colors.border, marginHorizontal: 10, marginBottom: 10, padding: 6, borderBottomLeftRadius: 14, borderBottomRightRadius: 14 }}>
        <Pressable accessibilityLabel="Take a photo of a receipt" disabled={busy} onPress={takePhoto} style={{ padding: 8, opacity: busy ? 0.4 : 1 }}>
          <Camera size={22} color={colors.muted} />
        </Pressable>
        <Pressable accessibilityLabel="Choose a photo from the gallery" disabled={busy} onPress={pickPhoto} style={{ padding: 8, opacity: busy ? 0.4 : 1 }}>
          <ImageIcon size={22} color={colors.muted} />
        </Pressable>
        <Pressable accessibilityLabel="Choose a PDF or scanned document" disabled={busy} onPress={pickPdf} style={{ padding: 8, opacity: busy ? 0.4 : 1 }}>
          <FileUp size={22} color={colors.muted} />
        </Pressable>
        <TextInput
          value={text}
          onChangeText={setText}
          onSubmitEditing={submit}
          placeholder="Type a message"
          placeholderTextColor={colors.faint}
          maxLength={4000}
          returnKeyType="send"
          accessibilityLabel="Message"
          style={{ flex: 1, minHeight: 40, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: '#fff', paddingHorizontal: 14, color: colors.text }}
        />
        <Pressable accessibilityLabel="Send" disabled={busy || !text.trim()} onPress={submit} style={{ height: 40, width: 40, borderRadius: 20, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', opacity: busy || !text.trim() ? 0.5 : 1 }}>
          <Send size={18} color="#fff" />
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

function Bubble({
  m,
  preview,
  busy,
  onTap,
  listOpen,
  onToggleList,
}: {
  m: ChatMessage;
  preview?: { uri: string; pdf: boolean };
  busy: boolean;
  onTap: (c: Choice) => void;
  listOpen: boolean;
  onToggleList: () => void;
}) {
  const mine = m.direction === 'IN';
  const choiceStyle = { borderWidth: 1, borderColor: colors.border, backgroundColor: '#f8fafc', borderRadius: 10, paddingVertical: 10, alignItems: 'center' as const, opacity: busy ? 0.5 : 1 };
  return (
    <View style={{ alignItems: mine ? 'flex-end' : 'flex-start' }}>
      <View style={{ maxWidth: '88%', backgroundColor: mine ? WA_OUT : '#fff', borderRadius: 14, padding: 8 }}>
        <View style={{ alignSelf: 'flex-start', backgroundColor: '#fef3c7', borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2, marginBottom: 4 }}>
          <Text style={{ fontSize: 9, fontWeight: '700', color: '#92400e', letterSpacing: 0.5 }}>TEST MESSAGE</Text>
        </View>
        {m.kind === 'file' && preview?.uri ? <Image source={{ uri: preview.uri }} style={{ width: 200, height: 220, borderRadius: 8, marginBottom: 4 }} resizeMode="cover" /> : null}
        {m.kind === 'file' && !preview?.uri ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {isPdfName(m.filename) ? <FileText size={16} color={colors.text} /> : <ImageIcon size={16} color={colors.text} />}
            <Text style={{ fontWeight: '600', color: colors.text }}>{m.filename ?? 'Receipt'}</Text>
          </View>
        ) : null}
        {m.text ? <Text style={{ color: colors.text, fontSize: 14 }}>{m.text}</Text> : null}
        {m.kind === 'buttons' && (
          <View style={{ marginTop: 8, gap: 6 }}>
            {m.buttons?.map((b) => (
              <Pressable key={b.id} accessibilityRole="button" disabled={busy} onPress={() => onTap(b)} style={choiceStyle}>
                <Text style={{ color: colors.primaryText, fontWeight: '600' }}>{b.title}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {m.kind === 'list' && (
          <View style={{ marginTop: 8, gap: 6 }}>
            <Pressable accessibilityRole="button" disabled={busy} onPress={onToggleList} style={choiceStyle}>
              <Text style={{ color: colors.primaryText, fontWeight: '600' }}>{m.buttonLabel ?? 'Choose'}</Text>
            </Pressable>
            {listOpen && (
              <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: '#fff' }}>
                {m.rows?.map((r, i) => (
                  <Pressable key={r.id} accessibilityRole="button" disabled={busy} onPress={() => onTap(r)} style={{ padding: 10, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: colors.border }}>
                    <Text style={{ fontWeight: '600', color: colors.text }}>{r.title}</Text>
                    {r.description ? <Text style={{ fontSize: 12, color: colors.muted }}>{r.description}</Text> : null}
                  </Pressable>
                ))}
              </View>
            )}
          </View>
        )}
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 4, marginTop: 4 }}>
          <Text style={{ fontSize: 10, color: colors.faint }}>{time(m.createdAt)}</Text>
          {mine ? <CheckCheck size={12} color={colors.faint} /> : null}
        </View>
      </View>
    </View>
  );
}
