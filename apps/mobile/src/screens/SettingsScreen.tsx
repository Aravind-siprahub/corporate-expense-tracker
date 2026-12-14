import { useEffect, useRef, useState } from 'react';
import { Alert, Linking, Pressable, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {
  Building2,
  Check,
  Copy,
  LogOut,
  MessageSquare,
  Trash2,
  User,
} from 'lucide-react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useSession } from '../session';
import {
  Btn,
  Chip,
  Field,
  Loading,
  Notice,
  Panel,
  Screen,
  colors,
  useMe,
} from '../ui';
import { PasswordField, RefField, type InputRef } from './AuthScreen';
import type { LinkedChannel, Me, OrgProfile } from '../lib/types';

const CHANNELS: { key: 'SLACK' | 'EMAIL'; label: string }[] = [
  { key: 'SLACK', label: 'Slack' },
  { key: 'EMAIL', label: 'Email' },
];

interface IssuedWhatsAppCode {
  code: string;
  expiresAt: string;
  /** The company number and a link that opens WhatsApp with the message already typed. Public; no Meta credential is involved. */
  whatsapp?: { number: string | null; url: string | null; message: string };
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

/** WhatsApp: connected or not, connect with a one-time code, open WhatsApp with the message typed, disconnect. */
function WhatsAppCard() {
  const qc = useQueryClient();
  const [issued, setIssued] = useState<IssuedWhatsAppCode | null>(null);
  const [copied, setCopied] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const expired = issued ? new Date(issued.expiresAt).getTime() <= now : false;

  // While a code is waiting, look every few seconds so the card turns to "Connected" by itself.
  const channels = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<LinkedChannel[]>('GET', '/corp/channels'),
    refetchInterval: (q) => (issued && !expired && !q.state.data?.some((c) => c.channel === 'WHATSAPP') ? 3000 : false),
  });
  const wa = channels.data?.find((c) => c.channel === 'WHATSAPP');
  // A code was issued here and the number is now linked: the link just happened.
  const justConnected = Boolean(wa && issued);

  useEffect(() => {
    if (!issued) return;
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, [issued]);

  const connect = useMutation({
    mutationFn: () => api<IssuedWhatsAppCode>('POST', '/corp/channels/link-code', { channel: 'WHATSAPP' }),
    onSuccess: (r) => {
      setIssued(r);
      setCopied(false);
      setOpenError(null);
      setNow(Date.now());
    },
  });
  const disconnect = useMutation({
    mutationFn: (id: string) => api('DELETE', `/corp/channels/${id}`),
    onSuccess: () => {
      setIssued(null);
      qc.invalidateQueries({ queryKey: ['channels'] });
    },
  });

  const openWhatsApp = async (url: string) => {
    setOpenError(null);
    try {
      await Linking.openURL(url);
    } catch {
      setOpenError('Could not open WhatsApp. Copy the code and send it to the company WhatsApp number yourself.');
    }
  };

  return (
    <View className="rounded-xl border border-slate-200 bg-white p-3">
      <View className="flex-row items-center justify-between">
        <Text className="text-sm font-semibold text-slate-900">WhatsApp</Text>
        <View className={`rounded-full px-2.5 py-0.5 ${wa ? 'bg-emerald-50' : 'bg-slate-100'}`}>
          <Text className={`text-xs font-medium ${wa ? 'text-emerald-700' : 'text-slate-600'}`}>
            {channels.isLoading ? 'Checking…' : wa ? 'Connected' : 'Not connected'}
          </Text>
        </View>
      </View>
      <Notice error={connect.error ?? disconnect.error ?? channels.error} />
      {openError && <Notice>{openError}</Notice>}
      {justConnected && wa && (
        <Notice tone="success">WhatsApp is connected. Send a receipt photo or describe an expense in WhatsApp to try it.</Notice>
      )}

      {wa ? (
        <View className="mt-3 gap-3">
          <Text className="text-sm text-slate-600">
            Connected number: <Text className="font-mono font-semibold text-slate-800">{wa.account}</Text>
          </Text>
          {wa.managed ? (
            <Text className="text-xs text-slate-500">Set up by your administrator</Text>
          ) : (
            <Btn
              label={disconnect.isPending ? 'Disconnecting…' : 'Disconnect WhatsApp'}
              variant="danger"
              icon={Trash2}
              disabled={disconnect.isPending}
              onPress={() =>
                Alert.alert('Disconnect WhatsApp', `Disconnect ${wa.account}? Messages from it will stop being accepted. You can connect it again later.`, [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Disconnect', style: 'destructive', onPress: () => disconnect.mutate(wa.id) },
                ])
              }
            />
          )}
        </View>
      ) : (
        <View className="mt-3 gap-3">
          <Text className="text-xs text-slate-500">
            Send receipt photos, PDFs or a short description of an expense to the company WhatsApp number.
          </Text>
          {!issued || expired ? (
            <View className="gap-3">
              {issued && expired && <Notice tone="warn">That code expired. Get a new one and send it within 15 minutes.</Notice>}
              <Btn
                label={connect.isPending ? 'Creating code…' : 'Connect WhatsApp'}
                icon={MessageSquare}
                disabled={connect.isPending}
                onPress={() => connect.mutate()}
              />
            </View>
          ) : (
            <View className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
              <View className="flex-row items-center justify-between rounded-lg bg-white px-3 py-2">
                <Text className="font-mono text-base font-bold tracking-widest text-slate-900" accessibilityLabel="Your one-time code">
                  {issued.code}
                </Text>
                <Pressable
                  onPress={async () => {
                    await Clipboard.setStringAsync(issued.code);
                    setCopied(true);
                  }}
                  className="flex-row items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1"
                >
                  <Copy size={14} color={colors.text2} />
                  <Text className="text-xs font-semibold text-slate-700">{copied ? 'Copied' : 'Copy'}</Text>
                </Pressable>
              </View>
              <Text className="mt-2 text-xs text-emerald-900">
                {issued.whatsapp?.url
                  ? '1. Tap Open WhatsApp. Your code is already typed in the message.\n2. Press Send, from the number you want to connect.\n3. Wait for the reply saying it is linked. This card updates by itself.'
                  : `1. Send this code in a WhatsApp message${issued.whatsapp?.number ? ` to ${issued.whatsapp.number}` : ' to the company WhatsApp number'}, from the number you want to connect.\n2. Wait for the reply saying it is linked. This card updates by itself.`}
              </Text>
              {issued.whatsapp?.url && (
                <View className="mt-3">
                  <Btn
                    label={`Open WhatsApp${issued.whatsapp.number ? ` (${issued.whatsapp.number})` : ''}`}
                    icon={MessageSquare}
                    onPress={() => openWhatsApp(issued.whatsapp!.url!)}
                  />
                </View>
              )}
              <Text className="mt-2 text-xs text-slate-500">The code works once and expires at {fmtTime(issued.expiresAt)} (15 minutes).</Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

export function SettingsScreen() {
  const me = useMe();
  const org = useQuery({
    queryKey: ['organization'],
    queryFn: () => api<OrgProfile>('GET', '/corp/organization'),
  });

  if (me.isLoading || org.isLoading) {
    return (
      <Screen title="Settings" subtitle="Profile, organisation and connected channels">
        <Loading />
      </Screen>
    );
  }
  if (!me.data) {
    return (
      <Screen title="Settings" subtitle="Profile, organisation and connected channels">
        <Notice error={me.error} />
      </Screen>
    );
  }

  return (
    <SettingsForm
      key={me.data.user.id}
      initial={me.data}
      initialOrg={org.data ?? null}
    />
  );
}

function SettingsForm({
  initial,
  initialOrg,
}: {
  initial: Me;
  initialOrg: OrgProfile | null;
}) {
  const qc = useQueryClient();
  const { signOut } = useSession();
  const isAdmin = initial.organization?.role === 'FINANCE_ADMIN';

  const [name, setName] = useState(initial.user.name);
  const [email, setEmail] = useState(initial.user.email);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savedProfile, setSavedProfile] = useState(false);

  const [orgName, setOrgName] = useState(
    initialOrg?.name ?? initial.organization?.name ?? '',
  );
  const [legalName, setLegalName] = useState(initialOrg?.legalName ?? '');
  const [gstin, setGstin] = useState(initialOrg?.gstin ?? '');
  const [savedOrg, setSavedOrg] = useState(false);

  const emailRef = useRef<InputRef>(null);

  const saveProfile = useMutation({
    mutationFn: async () => {
      await api('PATCH', '/me', {
        name: name.trim(),
        email: email.trim(),
        ...(newPassword ? { currentPassword, newPassword } : {}),
      });
    },
    onSuccess: () => {
      setSavedProfile(true);
      setCurrentPassword('');
      setNewPassword('');
      qc.invalidateQueries({ queryKey: ['me'] });
    },
  });

  const saveOrg = useMutation({
    mutationFn: async () => {
      await api('PATCH', '/corp/organization', {
        name: orgName.trim(),
        legalName: legalName.trim() || null,
        gstin: gstin.trim().toUpperCase() || null,
      });
    },
    onSuccess: () => {
      setSavedOrg(true);
      qc.invalidateQueries({ queryKey: ['me'] });
      qc.invalidateQueries({ queryKey: ['organization'] });
    },
  });

  // Connected messaging channels
  const [selectedChannel, setSelectedChannel] = useState<'SLACK' | 'EMAIL'>('SLACK');
  const [linkCode, setLinkCode] = useState<{
    channel: string;
    code: string;
    expiresAt: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const linked = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<LinkedChannel[]>('GET', '/corp/channels'),
  });

  const makeCode = useMutation({
    mutationFn: (channel: 'SLACK' | 'EMAIL') =>
      api<{ code: string; expiresAt: string }>('POST', '/corp/channels/link-code', {
        channel,
      }),
    onSuccess: (r) => {
      setLinkCode({
        channel: selectedChannel,
        code: r.code,
        expiresAt: r.expiresAt,
      });
      setCopied(false);
    },
  });

  const unlink = useMutation({
    mutationFn: (id: string) => api('DELETE', `/corp/channels/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['channels'] }),
  });
  // WhatsApp has its own card; the list below is for Slack and email.
  const otherChannels = (linked.data ?? []).filter((c) => c.channel !== 'WHATSAPP');

  return (
    <Screen title="Settings" subtitle="Profile, organisation and connected channels">
      <Panel title="Profile Information" icon={User} tone="blue">
        <View className="gap-4">
          <Notice error={saveProfile.error} />
          {savedProfile && <Notice tone="success">Profile saved.</Notice>}
          <RefField
            label="Name"
            value={name}
            onChangeText={setName}
            autoComplete="name"
            textContentType="name"
            autoCapitalize="words"
            returnKeyType="next"
            onSubmitEditing={() => emailRef.current?.focus()}
          />
          <RefField
            ref={emailRef}
            label="Email"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            textContentType="emailAddress"
          />
          <PasswordField
            label="Current password"
            value={currentPassword}
            onChangeText={setCurrentPassword}
            placeholder="Only needed if changing password"
          />
          <PasswordField
            label="New password"
            value={newPassword}
            onChangeText={setNewPassword}
            placeholder="Leave empty to keep current"
            isNew
          />
          <View className="flex-row gap-3 pt-1">
            <View className="flex-1">
              <Btn
                label={saveProfile.isPending ? 'Saving…' : 'Save Changes'}
                icon={Check}
                onPress={() => {
                  setSavedProfile(false);
                  saveProfile.mutate();
                }}
                disabled={saveProfile.isPending}
              />
            </View>
            <View className="flex-1">
              <Btn
                label="Log Out"
                variant="ghost"
                icon={LogOut}
                onPress={signOut}
              />
            </View>
          </View>
        </View>
      </Panel>

      <Panel title="Organisation Profile" icon={Building2} tone="purple">
        <View className="gap-3">
          <Notice error={saveOrg.error} />
          {savedOrg && <Notice tone="success">Organisation updated.</Notice>}
          <Field
            label={`Organisation name${isAdmin ? '' : ' (finance admin only)'}`}
            value={orgName}
            onChangeText={setOrgName}
            editable={isAdmin}
          />
          <Field
            label={`Legal name${isAdmin ? ' (optional)' : ''}`}
            value={legalName}
            onChangeText={setLegalName}
            editable={isAdmin}
            placeholder="e.g. Acme Technologies Pvt Ltd"
          />
          <Field
            label={`Company GSTIN${isAdmin ? ' (optional)' : ''}`}
            value={gstin}
            onChangeText={(t) => setGstin(t.toUpperCase())}
            editable={isAdmin}
            autoCapitalize="characters"
            maxLength={15}
            placeholder="27AAPFU0939F1ZV"
          />
          {isAdmin && (
            <Btn
              label={saveOrg.isPending ? 'Saving…' : 'Save Organisation'}
              variant="ghost"
              icon={Check}
              disabled={saveOrg.isPending || orgName.trim().length < 2}
              onPress={() => {
                setSavedOrg(false);
                saveOrg.mutate();
              }}
            />
          )}
        </View>
      </Panel>

      <Panel title="Connected Messaging Channels" icon={MessageSquare} tone="teal">
        <View className="gap-3">
          <Text className="text-xs text-slate-500">
            Connect WhatsApp, Slack or email to submit receipt photos and text expenses from chat. Nothing is submitted until you confirm it.
          </Text>
          <WhatsAppCard />
          <Notice error={linked.error ?? makeCode.error ?? unlink.error} />

          {otherChannels.length > 0 && (
            <View className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-slate-50 px-3">
              {otherChannels.map((c) => (
                <View
                  key={c.id}
                  className="flex-row items-center justify-between py-2.5"
                >
                  <View>
                    <Text className="text-sm font-semibold text-slate-800">
                      {c.channel} · <Text className="font-mono">{c.account}</Text>
                    </Text>
                    <Text className="text-xs text-slate-500">
                      Linked{' '}
                      {new Date(c.verifiedAt).toLocaleDateString('en-IN', {
                        dateStyle: 'medium',
                      })}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() =>
                      Alert.alert(
                        'Unlink account',
                        `Unlink ${c.channel} (${c.account})?`,
                        [
                          { text: 'Cancel', style: 'cancel' },
                          {
                            text: 'Unlink',
                            style: 'destructive',
                            onPress: () => unlink.mutate(c.id),
                          },
                        ],
                      )
                    }
                    className="rounded-lg p-2 active:bg-rose-50"
                  >
                    <Trash2 size={16} color={colors.danger} />
                  </Pressable>
                </View>
              ))}
            </View>
          )}

          <View>
            <Text className="mb-1.5 text-xs font-medium text-slate-500">
              Link Slack or email with a one-time code:
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {CHANNELS.map((c) => (
                <Chip
                  key={c.key}
                  label={c.label}
                  active={selectedChannel === c.key}
                  onPress={() => setSelectedChannel(c.key)}
                />
              ))}
            </View>
          </View>

          <Btn
            label={
              makeCode.isPending
                ? 'Generating…'
                : `Get ${selectedChannel} link code`
            }
            variant="ghost"
            disabled={makeCode.isPending}
            onPress={() => makeCode.mutate(selectedChannel)}
          />

          {linkCode && (
            <View className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
              <Text className="text-xs text-emerald-900">
                Send this code from your {linkCode.channel} account within 15 minutes to link it:
              </Text>
              <View className="mt-2 flex-row items-center justify-between rounded-lg bg-white px-3 py-2">
                <Text className="font-mono text-base font-bold tracking-widest text-slate-900">
                  {linkCode.code}
                </Text>
                <Pressable
                  onPress={async () => {
                    await Clipboard.setStringAsync(linkCode.code);
                    setCopied(true);
                  }}
                  className="flex-row items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1"
                >
                  <Copy size={14} color={colors.text2} />
                  <Text className="text-xs font-semibold text-slate-700">
                    {copied ? 'Copied' : 'Copy'}
                  </Text>
                </Pressable>
              </View>
            </View>
          )}
        </View>
      </Panel>
    </Screen>
  );
}
