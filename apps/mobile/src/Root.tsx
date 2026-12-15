import { View } from 'react-native';
import { DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import {
  Camera,
  CheckSquare,
  Ellipsis,
  LayoutDashboard,
  Plus,
  Receipt,
  type LucideIcon,
} from 'lucide-react-native';
import { useSession } from './session';
import {
  UpdatingIndicator,
  colors,
  navShadow,
  useMe,
} from './ui';
import { BootScreen } from './BootScreen';
import { restartWait } from './lib/connection';
import { warmUpServer } from './lib/warmup';
import { AuthScreen } from './screens/AuthScreen';
import { OnboardingScreen } from './screens/OnboardingScreen';
import { DashboardScreen } from './screens/DashboardScreen';
import { HistoryScreen } from './screens/HistoryScreen';
import { ExpenseFormScreen } from './screens/ExpenseFormScreen';
import { ExpenseDetailScreen } from './screens/ExpenseDetailScreen';
import {
  ConfirmExpenseScreen,
  ScanReceiptScreen,
} from './screens/ScanReceiptScreen';
import { ApprovalsScreen } from './screens/ApprovalsScreen';
import { ReimbursementsScreen } from './screens/ReimbursementsScreen';
import { ReportsScreen } from './screens/ReportsScreen';
import { AuditLogScreen } from './screens/AuditLogScreen';
import { NotificationsScreen } from './screens/NotificationsScreen';
import { PoliciesScreen } from './screens/PoliciesScreen';
import { AccountsScreen } from './screens/AccountsScreen';
import { PeopleScreen } from './screens/PeopleScreen';
import { MoreScreen } from './screens/MoreScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { TestChatScreen } from './screens/TestChatScreen';

const Tab = createBottomTabNavigator();
const Stack = createNativeStackNavigator();

const icon = (Icon: LucideIcon) => {
  const TabIcon = ({ color, size }: { color: string; size: number }) => (
    <Icon color={color} size={size} />
  );
  TabIcon.displayName = `TabIcon(${Icon.displayName ?? 'icon'})`;
  return TabIcon;
};

const Empty = () => null;

/** Page header like the web: soft blue page colour, bold dark title, no divider line. */
const headerOptions = {
  headerStyle: { backgroundColor: colors.page },
  headerShadowVisible: false,
  headerTitleStyle: { fontWeight: '700' as const, color: colors.text },
  headerTintColor: colors.primaryDark,
  contentStyle: { backgroundColor: colors.page },
};

function Tabs() {
  const insets = useSafeAreaInsets();
  const me = useMe();
  const role = me.data?.organization?.role;
  const isApprover = role === 'MANAGER' || role === 'FINANCE_ADMIN';

  return (
    <Tab.Navigator
      screenOptions={{
        ...headerOptions,
        headerShown: false,
        tabBarActiveTintColor: colors.primaryDark,
        tabBarInactiveTintColor: colors.muted,
        tabBarLabelStyle: { fontSize: 11, fontWeight: '500' },
        tabBarStyle: {
          backgroundColor: 'rgba(255,255,255,0.97)',
          borderTopColor: '#e2e8f0',
          height: 56 + insets.bottom,
          paddingTop: 4,
          paddingBottom: Math.max(insets.bottom, 8),
        },
      }}
    >
      <Tab.Screen
        name="Home"
        component={DashboardScreen}
        options={{
          title: 'Home',
          tabBarLabel: 'Home',
          tabBarIcon: icon(LayoutDashboard),
        }}
      />
      <Tab.Screen
        name="History"
        component={HistoryScreen}
        options={{
          title: 'Expenses',
          tabBarLabel: 'Expenses',
          tabBarIcon: icon(Receipt),
        }}
      />
      <Tab.Screen
        name="Add"
        component={Empty}
        options={{
          tabBarLabel: '',
          tabBarAccessibilityLabel: 'Add expense',
          tabBarIcon: () => (
            <View
              style={{
                marginTop: -22,
                height: 56,
                width: 56,
                borderRadius: 28,
                backgroundColor: colors.primary,
                alignItems: 'center',
                justifyContent: 'center',
                ...navShadow,
              }}
            >
              <Plus color="white" size={30} />
            </View>
          ),
        }}
        listeners={({ navigation }) => ({
          tabPress: (e) => {
            e.preventDefault();
            navigation.navigate('ExpenseForm');
          },
        })}
      />
      {isApprover ? (
        <Tab.Screen
          name="ApprovalsTab"
          component={ApprovalsScreen}
          options={{
            title: 'Approvals',
            tabBarLabel: 'Approvals',
            tabBarIcon: icon(CheckSquare),
          }}
        />
      ) : (
        <Tab.Screen
          name="ScanTab"
          component={ScanReceiptScreen}
          options={{
            title: 'Scan Receipt',
            tabBarLabel: 'Scan',
            tabBarIcon: icon(Camera),
          }}
        />
      )}
      <Tab.Screen
        name="More"
        component={MoreScreen}
        options={{ tabBarIcon: icon(Ellipsis) }}
      />
    </Tab.Navigator>
  );
}

function Main() {
  return (
    <NavigationContainer
      theme={{
        ...DefaultTheme,
        colors: {
          ...DefaultTheme.colors,
          background: colors.page,
          primary: colors.primary,
        },
      }}
    >
      <Stack.Navigator screenOptions={headerOptions}>
        <Stack.Screen
          name="Tabs"
          component={Tabs}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="ExpenseForm"
          component={ExpenseFormScreen}
          options={({ route }) => ({
            title: (route.params as { id?: string } | undefined)?.id
              ? 'Edit Expense'
              : 'Add Expense',
            presentation: 'modal',
          })}
        />
        <Stack.Screen
          name="Notifications"
          component={NotificationsScreen}
          options={{ title: 'Notifications' }}
        />
        <Stack.Screen
          name="ExpenseDetail"
          component={ExpenseDetailScreen}
          options={{ title: 'Expense Details' }}
        />
        <Stack.Screen
          name="ScanReceipt"
          component={ScanReceiptScreen}
          options={{ title: 'Scan Receipt' }}
        />
        <Stack.Screen
          name="ConfirmExpense"
          component={ConfirmExpenseScreen}
          options={{ title: 'Confirm Expense' }}
        />
        <Stack.Screen
          name="Approvals"
          component={ApprovalsScreen}
          options={{ title: 'Approvals' }}
        />
        <Stack.Screen
          name="Reimbursements"
          component={ReimbursementsScreen}
          options={{ title: 'Reimbursements' }}
        />
        <Stack.Screen
          name="Reports"
          component={ReportsScreen}
          options={{ title: 'Reports & GST' }}
        />
        <Stack.Screen
          name="AuditLog"
          component={AuditLogScreen}
          options={{ title: 'Audit Log' }}
        />
        <Stack.Screen
          name="Policies"
          component={PoliciesScreen}
          options={{ title: 'Expense Policies' }}
        />
        <Stack.Screen
          name="Accounts"
          component={AccountsScreen}
          options={{ title: 'Chart of Accounts' }}
        />
        <Stack.Screen
          name="People"
          component={PeopleScreen}
          options={{ title: 'People & Invites' }}
        />
        <Stack.Screen
          name="Settings"
          component={SettingsScreen}
          options={{ title: 'Settings' }}
        />
        {/* Development and authorised demos only: the More menu shows it only when the server has the simulator on. */}
        <Stack.Screen
          name="TestChat"
          component={TestChatScreen}
          options={{ title: 'Test chat' }}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
}

export function Root() {
  const { ready, signedIn, signOut } = useSession();
  const me = useMe(ready && signedIn);

  const retry = () => {
    restartWait();
    void warmUpServer();
    void me.refetch();
  };

  let body;
  if (!ready) body = <BootScreen />;
  else if (!signedIn) body = <AuthScreen />;
  else if (me.data)
    body = me.data.organization ? (
      <Main />
    ) : (
      <OnboardingScreen name={me.data.user.name} />
    );
  else if (me.error)
    body = (
      <BootScreen
        error={me.error.message}
        onRetry={retry}
        onLogout={signOut}
      />
    );
  else body = <BootScreen onRetry={retry} />;

  return (
    <View style={{ flex: 1 }}>
      {body}
      <UpdatingIndicator />
      <StatusBar style="dark" />
    </View>
  );
}
