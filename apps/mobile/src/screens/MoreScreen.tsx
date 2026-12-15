import { Pressable, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import {
  Banknote,
  BarChart3,
  BookOpen,
  Camera,
  CheckSquare,
  ChevronRight,
  FlaskConical,
  History,
  LogOut,
  Settings,
  ShieldCheck,
  Users,
  type LucideIcon,
} from 'lucide-react-native';
import { ROLE_LABEL, type OrgRole } from '../lib/types';
import {
  Avatar,
  IconTile,
  Screen,
  cardShadow,
  colors,
  useMe,
  type Tone,
} from '../ui';
import { useSession } from '../session';

const items: {
  route: string;
  label: string;
  icon: LucideIcon;
  tone: Tone;
  roles?: OrgRole[];
}[] = [
  { route: 'ScanReceipt', label: 'Scan Receipt', icon: Camera, tone: 'purple' },
  {
    route: 'Approvals',
    label: 'Approvals',
    icon: CheckSquare,
    tone: 'green',
    roles: ['MANAGER', 'FINANCE_ADMIN'],
  },
  {
    route: 'Reimbursements',
    label: 'Reimbursements',
    icon: Banknote,
    tone: 'teal',
  },
  {
    route: 'Reports',
    label: 'Reports & GST',
    icon: BarChart3,
    tone: 'blue',
    roles: ['MANAGER', 'FINANCE_ADMIN'],
  },
  {
    route: 'AuditLog',
    label: 'Audit Log',
    icon: History,
    tone: 'slate',
    roles: ['FINANCE_ADMIN'],
  },
  {
    route: 'Accounts',
    label: 'Chart of Accounts',
    icon: BookOpen,
    tone: 'amber',
    roles: ['FINANCE_ADMIN'],
  },
  {
    route: 'Policies',
    label: 'Expense Policies',
    icon: ShieldCheck,
    tone: 'teal',
    roles: ['MANAGER', 'FINANCE_ADMIN'],
  },
  {
    route: 'People',
    label: 'People & Invites',
    icon: Users,
    tone: 'blue',
    roles: ['MANAGER', 'FINANCE_ADMIN'],
  },
  { route: 'Settings', label: 'Settings', icon: Settings, tone: 'slate' },
];

// Developer tool, hidden from normal navigation: shown only when the server has the simulator on AND EXPO_PUBLIC_SHOW_DEV_TOOLS=true.
const testChatItem: (typeof items)[number] = { route: 'TestChat', label: 'Test chat (simulated WhatsApp)', icon: FlaskConical, tone: 'amber' };
const adminTasks = new Set(['People', 'Accounts', 'Policies', 'AuditLog', 'Settings']);
const adminDescriptions: Record<string, string> = {
  People: 'Invite people and assign roles',
  Accounts: 'Create and organise expense accounts',
  Policies: 'Set expense rules and approval limits',
  AuditLog: 'See who changed what and when',
  Settings: 'Manage your profile and organisation',
};

export function MoreScreen() {
  const nav = useNavigation<any>();
  const me = useMe();
  const { signOut } = useSession();
  const name = me.data?.user.name ?? '';
  const org = me.data?.organization;
  const sim = useQuery({
    queryKey: ['sim-status'],
    queryFn: () => api<{ enabled: boolean }>('GET', '/corp/simulator/status'),
    enabled: Boolean(org),
    retry: false,
    staleTime: 5 * 60_000,
  });
  const visibleItems = [...items, ...(sim.data?.enabled === true && process.env.EXPO_PUBLIC_SHOW_DEV_TOOLS === 'true' ? [testChatItem] : [])].filter(
    (item) => !item.roles || (org && item.roles.includes(org.role)),
  );
  const isAdmin = org?.role === 'FINANCE_ADMIN';
  const renderItems = (entries: typeof items) => entries.map((item, i) => (
    <Pressable
      key={item.route}
      accessibilityRole="button"
      accessibilityLabel={`Open ${item.label}`}
      accessibilityHint={isAdmin ? adminDescriptions[item.route] : undefined}
      onPress={() => nav.navigate(item.route)}
      className={`flex-row items-center gap-3 rounded-xl px-3 py-3.5 active:bg-slate-50 ${i > 0 ? 'border-t border-slate-100' : ''}`}
    >
      <IconTile icon={item.icon} tone={item.tone} />
      <View className="min-w-0 flex-1">
        <Text className="text-sm font-medium text-slate-800">{item.label}</Text>
        {isAdmin && adminDescriptions[item.route] && (
          <Text className="mt-0.5 text-xs text-slate-500">{adminDescriptions[item.route]}</Text>
        )}
      </View>
      <ChevronRight color={colors.chevron} size={18} />
    </Pressable>
  ));

  return (
    <Screen title="More">
      <View
        accessible
        accessibilityLabel={`Signed in as ${name}${org ? `, ${org.name}, ${ROLE_LABEL[org.role]}` : ''}`}
        className="flex-row items-center gap-3 rounded-2xl border border-slate-200/70 bg-white p-4"
        style={cardShadow}
      >
        <Avatar name={name || '?'} size={48} />
        <View className="min-w-0 flex-1">
          <Text numberOfLines={1} className="text-base font-semibold text-slate-900">
            {name}
          </Text>
          {org ? (
            <Text numberOfLines={1} className="text-xs text-slate-500">
              {org.name} · {ROLE_LABEL[org.role]}
            </Text>
          ) : null}
        </View>
      </View>

      {isAdmin && (
        <View className="gap-1.5">
          <Text accessibilityRole="header" className="px-1 text-sm font-semibold text-slate-700">Administration</Text>
          <View className="rounded-2xl border border-slate-200/70 bg-white p-2" style={cardShadow}>
            {renderItems(visibleItems.filter((item) => adminTasks.has(item.route)))}
          </View>
          <Text accessibilityRole="header" className="mt-3 px-1 text-sm font-semibold text-slate-700">Expense workflows</Text>
        </View>
      )}
      <View
        className="rounded-2xl border border-slate-200/70 bg-white p-2"
        style={cardShadow}
      >
        {renderItems(isAdmin ? visibleItems.filter((item) => !adminTasks.has(item.route)) : visibleItems)}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Log out"
          onPress={() => signOut()}
          className="flex-row items-center gap-3 rounded-xl border-t border-slate-100 px-3 py-3.5 active:bg-rose-50"
        >
          <IconTile icon={LogOut} tone="red" />
          <Text className="flex-1 text-sm font-medium text-rose-600">
            Log out
          </Text>
        </Pressable>
      </View>
    </Screen>
  );
}
