import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Linking,
  Pressable,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import {
  settingsOrganisationInput,
  settingsProfileInput,
} from '@repo/validators';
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
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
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
interface ChannelSettings {
  accounts: LinkedChannel[];
  available: Record<'WHATSAPP' | 'SLACK' | 'EMAIL', boolean>;
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
  });

/** WhatsApp: connected or not, connect with a one-time code, open WhatsApp with the message typed, disconnect. */
function WhatsAppCard({
  channels,
}: {
  channels: UseQueryResult<ChannelSettings>;
}) {
  const qc = useQueryClient();
  const [issued, setIssued] = useState<IssuedWhatsAppCode | null>(null);
  const [copied, setCopied] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const expired = issued ? new Date(issued.expiresAt).getTime() <= now : false;

  const wa = channels.data?.accounts?.find((c) => c.channel === 'WHATSAPP');
  const available = channels.data?.available?.WHATSAPP;
  const { refetch } = channels;
  // A code was issued here and the number is now linked: the link just happened.
  const justConnected = Boolean(wa && issued);

  useEffect(() => {
    if (!issued || expired || wa) return;
    const id = setInterval(() => {
      setNow(Date.now());
      void refetch();
    }, 4000);
    return () => clearInterval(id);
  }, [issued, expired, wa, refetch]);

  const connect = useMutation({
    mutationFn: () =>
      api<IssuedWhatsAppCode>('POST', '/corp/channels/link-code', {
        channel: 'WHATSAPP',
      }),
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
      setOpenError(
        'Could not open WhatsApp. Copy the code and send it to the company WhatsApp number yourself.'
      );
    }
  };

  return (
    <View className="rounded-xl border border-slate-200 bg-white p-3">
      <View className="flex-row items-center justify-between">
        <Text className="text-sm font-semibold text-slate-900">WhatsApp</Text>
        <View
          className={`rounded-full px-2.5 py-0.5 ${wa ? 'bg-emerald-50' : 'bg-slate-100'}`}
        >
          <Text
            className={`text-xs font-medium ${wa ? 'text-emerald-700' : 'text-slate-600'}`}
          >
            {channels.isLoading
              ? 'Checking…'
              : available === false
                ? 'Not configured'
                : wa
                  ? 'Connected'
                  : !available
                    ? 'Status unavailable'
                    : 'Not connected'}
          </Text>
        </View>
      </View>
      <Notice error={connect.error ?? disconnect.error} />
      {openError && <Notice>{openError}</Notice>}
      {justConnected && wa && (
        <Notice tone="success">
          WhatsApp is connected. Send a receipt photo or describe an expense in
          WhatsApp to try it.
        </Notice>
      )}

      {wa ? (
        <View className="mt-3 gap-3">
          <Text className="text-sm text-slate-600">
            Connected number:{' '}
            <Text className="font-mono font-semibold text-slate-800">
              {wa.account}
            </Text>
          </Text>
          {wa.managed ? (
            <Text className="text-xs text-slate-500">
              Set up by your administrator
            </Text>
          ) : (
            <Btn
              label={
                disconnect.isPending ? 'Disconnecting…' : 'Disconnect WhatsApp'
              }
              variant="danger"
              icon={Trash2}
              disabled={disconnect.isPending}
              onPress={() =>
                Alert.alert(
                  'Disconnect WhatsApp',
                  `Disconnect ${wa.account}? Messages from it will stop being accepted. You can connect it again later.`,
                  [
                    { text: 'Cancel', style: 'cancel' },
                    {
                      text: 'Disconnect',
                      style: 'destructive',
                      onPress: () => disconnect.mutate(wa.id),
                    },
                  ]
                )
              }
            />
          )}
        </View>
      ) : (
        <View className="mt-3 gap-3">
          <Text className="text-xs text-slate-500">
            Send receipt photos, PDFs or a short description of an expense to
            the company WhatsApp number.
          </Text>
          {!issued || expired ? (
            <View className="gap-3">
              {issued && expired && (
                <Notice tone="warn">
                  That code expired. Get a new one and send it within 15
                  minutes.
                </Notice>
              )}
              <Btn
                label={
                  connect.isPending ? 'Creating code…' : 'Connect WhatsApp'
                }
                icon={MessageSquare}
                disabled={connect.isPending || !available}
                onPress={() => connect.mutate()}
              />
            </View>
          ) : (
            <View className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
              <View className="flex-row items-center justify-between rounded-lg bg-white px-3 py-2">
                <Text
                  className="font-mono text-base font-bold tracking-widest text-slate-900"
                  accessibilityLabel="Your one-time code"
                >
                  {issued.code}
                </Text>
                <Pressable
                  onPress={async () => {
                    try {
                      await Clipboard.setStringAsync(issued.code);
                      setCopied(true);
                      setOpenError(null);
                    } catch {
                      setOpenError('Could not copy the code. You can type it manually.');
                    }
                  }}
                  className="flex-row items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1"
                >
                  <Copy size={14} color={colors.text2} />
                  <Text className="text-xs font-semibold text-slate-700">
                    {copied ? 'Copied' : 'Copy'}
                  </Text>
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
              <Text className="mt-2 text-xs text-slate-500">
                The code works once and expires at {fmtTime(issued.expiresAt)}{' '}
                (15 minutes).
              </Text>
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
      <Screen
        title="Settings"
        subtitle="Profile, organisation and connected channels"
      >
        <Loading />
      </Screen>
    );
  }
  if (!me.data || (!org.data && org.error)) {
    return (
      <Screen
        title="Settings"
        subtitle="Profile, organisation and connected channels"
      >
        <Notice
          error={me.error ?? org.error}
          onRetry={() => {
            if (!me.data) void me.refetch();
            if (!org.data) void org.refetch();
          }}
          retrying={me.isFetching || org.isFetching}
        />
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
  const wide = useWindowDimensions().width >= 850;

  const [name, setName] = useState(initial.user.name);
  const [email, setEmail] = useState(initial.user.email);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savedProfile, setSavedProfile] = useState(false);

  const [orgName, setOrgName] = useState(
    initialOrg?.name ?? initial.organization?.name ?? ''
  );
  const [legalName, setLegalName] = useState(initialOrg?.legalName ?? '');
  const [gstin, setGstin] = useState(initialOrg?.gstin ?? '');
  const [savedOrg, setSavedOrg] = useState(false);

  const emailRef = useRef<InputRef>(null);

  const saveProfile = useMutation({
    mutationFn: async () => {
      await api(
        'PATCH',
        '/me',
        settingsProfileInput(name, email, currentPassword, newPassword)
      );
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
      return api<OrgProfile>(
        'PATCH',
        '/corp/organization',
        settingsOrganisationInput(orgName, legalName, gstin)
      );
    },
    onSuccess: (updated) => {
      setSavedOrg(true);
      qc.setQueryData(['organization'], updated);
      qc.invalidateQueries({ queryKey: ['me'] });
    },
  });

  // Connected messaging channels
  const [selectedChannel, setSelectedChannel] = useState<'SLACK' | 'EMAIL'>(
    'SLACK'
  );
  const [linkCode, setLinkCode] = useState<{
    channel: string;
    code: string;
    expiresAt: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const linked = useQuery({
    queryKey: ['channels', 'settings'],
    queryFn: () =>
      api<ChannelSettings>('GET', '/corp/channels?includeAvailability=true'),
    refetchInterval: (query) =>
      linkCode &&
      Date.parse(linkCode.expiresAt) > Date.now() &&
      !query.state.data?.accounts?.some(
        (channel) => channel.channel === linkCode.channel
      )
        ? 4000
        : false,
  });
  const linkedCode =
    linkCode &&
    linked.data?.accounts?.some(
      (channel) => channel.channel === linkCode.channel
    );
  const [expiredCode, setExpiredCode] = useState<string | null>(null);
  useEffect(() => {
    if (!linkCode) return;
    const timer = setTimeout(
      () => setExpiredCode(linkCode.code),
      Math.max(0, Date.parse(linkCode.expiresAt) - Date.now())
    );
    return () => clearTimeout(timer);
  }, [linkCode]);

  const makeCode = useMutation({
    mutationFn: (channel: 'SLACK' | 'EMAIL') =>
      api<{ code: string; expiresAt: string }>(
        'POST',
        '/corp/channels/link-code',
        {
          channel,
        }
      ),
    onSuccess: (r, channel) => {
      setLinkCode({
        channel,
        code: r.code,
        expiresAt: r.expiresAt,
      });
      setCopied(false);
      setCopyError(null);
      setExpiredCode(null);
    },
  });

  const unlink = useMutation({
    mutationFn: (id: string) => api('DELETE', `/corp/channels/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['channels'] }),
  });
  // WhatsApp has its own card; the list below is for Slack and email.
  const otherChannels = (linked.data?.accounts ?? []).filter(
    (c) => c.channel === 'SLACK' || c.channel === 'EMAIL'
  );

  return (
    <Screen
      title="Settings"
      subtitle="Manage your profile, organisation and messaging channels."
      backgroundColor="#F4F7FF"
    >
      <View className={wide ? 'flex-row items-start gap-4' : 'gap-4'}>
        <View className={wide ? 'min-w-0 flex-1' : undefined}>
          <Panel title="Profile Information" icon={User} tone="blue">
            <View className="gap-4">
              <Notice error={saveProfile.error} />
              {savedProfile && <Notice tone="success">Profile saved.</Notice>}
              <RefField
                label="Full name"
                editable={!saveProfile.isPending}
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
                label="Work email"
                editable={!saveProfile.isPending}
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
                editable={!saveProfile.isPending}
              />
              <PasswordField
                label="New password"
                value={newPassword}
                onChangeText={setNewPassword}
                placeholder="Leave empty to keep current"
                editable={!saveProfile.isPending}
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
                    disabled={saveProfile.isPending}
                    onPress={signOut}
                  />
                </View>
              </View>
            </View>
          </Panel>
        </View>

        <View className={wide ? 'min-w-0 flex-1' : undefined}>
          <Panel title="Organisation Profile" icon={Building2} tone="purple">
            <View className="gap-3">
              <Notice error={saveOrg.error} />
              {savedOrg && (
                <Notice tone="success">Organisation updated.</Notice>
              )}
              <Field
                label="Organisation name (required)"
                value={orgName}
                onChangeText={setOrgName}
                editable={isAdmin && !saveOrg.isPending}
              />
              <Field
                label="Registered legal name (optional)"
                value={legalName}
                onChangeText={setLegalName}
                editable={isAdmin && !saveOrg.isPending}
              />
              <Field
                label={`Company GSTIN${isAdmin ? ' (optional)' : ''}`}
                value={gstin}
                onChangeText={(t) => setGstin(t.toUpperCase())}
                editable={isAdmin && !saveOrg.isPending}
                autoCapitalize="characters"
                maxLength={15}
              />
              {isAdmin && (
                <Btn
                  label={saveOrg.isPending ? 'Saving…' : 'Save Organisation'}
                  icon={Check}
                  disabled={saveOrg.isPending}
                  onPress={() => {
                    setSavedOrg(false);
                    saveOrg.mutate();
                  }}
                />
              )}
            </View>
          </Panel>
        </View>
      </View>

      <Panel
        title="Connected Messaging Channels"
        icon={MessageSquare}
        tone="teal"
      >
        <View className="gap-3">
          <Text className="text-xs text-slate-500">
            Send receipts or expense details from WhatsApp, Slack or email.
            Nothing is submitted for approval until you confirm it.
          </Text>
          <Notice
            error={linked.error}
            onRetry={() => void linked.refetch()}
            retrying={linked.isFetching}
          />
          <WhatsAppCard channels={linked} />
          <Notice error={makeCode.error ?? unlink.error} />
          <Notice error={copyError} />

          {otherChannels.length > 0 && (
            <View className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-slate-50 px-3">
              {otherChannels.map((c) => (
                <View
                  key={c.id}
                  className="flex-row items-center justify-between py-2.5"
                >
                  <View>
                    <Text className="text-sm font-semibold text-slate-800">
                      {c.channel} ·{' '}
                      <Text className="font-mono">{c.account}</Text>
                    </Text>
                    <Text className="text-xs text-slate-500">
                      Linked{' '}
                      {new Date(c.verifiedAt).toLocaleDateString('en-IN', {
                        dateStyle: 'medium',
                      })}
                    </Text>
                  </View>
                  {!c.managed && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Disconnect ${c.channel} account ${c.account}`}
                      disabled={unlink.isPending}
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
                          ]
                        )
                      }
                      className="rounded-lg p-2 active:bg-rose-50"
                    >
                      <Trash2 size={16} color={colors.danger} />
                    </Pressable>
                  )}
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
                  label={`${c.label} · ${linked.isPending ? 'Checking…' : linked.data?.available?.[c.key] === false ? 'Not configured' : otherChannels.some((account) => account.channel === c.key) ? 'Connected' : !linked.data?.available?.[c.key] ? 'Status unavailable' : 'Not connected'}`}
                  active={selectedChannel === c.key}
                  onPress={() => {
                    if (makeCode.isPending) return;
                    setSelectedChannel(c.key);
                    setLinkCode(null);
                    makeCode.reset();
                  }}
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
            disabled={
              makeCode.isPending || !linked.data?.available?.[selectedChannel]
            }
            onPress={() => makeCode.mutate(selectedChannel)}
          />
          {linked.data?.available?.[selectedChannel] === false && (
            <Text className="text-xs text-slate-500">
              Ask your administrator to set up this channel before connecting.
            </Text>
          )}

          {linkedCode && <Notice tone="success">Account connected.</Notice>}
          {linkCode && !linkedCode && expiredCode === linkCode.code && (
            <Notice tone="warn">
              This code expired. Generate a new one to connect.
            </Notice>
          )}
          {linkCode && !linkedCode && expiredCode !== linkCode.code && (
            <View className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
              <Text className="text-xs text-emerald-900">
                {linkCode.channel === 'SLACK'
                  ? 'Send this code in a direct message to the Expense Tracker app in Slack.'
                  : 'Send this code as the subject or first line to your company expenses mailbox from the email you want to connect.'}{' '}
                It expires at {fmtTime(linkCode.expiresAt)}.
              </Text>
              <View className="mt-2 flex-row items-center justify-between rounded-lg bg-white px-3 py-2">
                <Text className="font-mono text-base font-bold tracking-widest text-slate-900">
                  {linkCode.code}
                </Text>
                <Pressable
                  onPress={async () => {
                    try {
                      await Clipboard.setStringAsync(linkCode.code);
                      setCopied(true);
                      setCopyError(null);
                    } catch {
                      setCopyError('Could not copy the code. You can type it manually.');
                    }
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
