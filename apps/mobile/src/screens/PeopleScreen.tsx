import { useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Mail, UserPlus, Users, X } from 'lucide-react-native';
import { api } from '../lib/api';
import {
  ROLE_LABEL,
  type Department,
  type Invite,
  type OrgRole,
  type Person,
} from '../lib/types';
import {
  Avatar,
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
import { DepartmentPanel } from './DepartmentPanel';

const ROLES: OrgRole[] = ['EMPLOYEE', 'MANAGER', 'FINANCE_ADMIN'];

export function PeopleScreen() {
  const qc = useQueryClient();
  const me = useMe();
  const role = me.data?.organization?.role;
  const isFinance = role === 'FINANCE_ADMIN';

  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<OrgRole>('EMPLOYEE');
  const [managerId, setManagerId] = useState('');
  const [fresh, setFresh] = useState<{
    email: string;
    code: string;
    emailSent: boolean;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);

  const people = useQuery({
    queryKey: ['people'],
    queryFn: () => api<Person[]>('GET', '/corp/employees'),
    enabled: role === 'MANAGER' || role === 'FINANCE_ADMIN',
  });

  const invites = useQuery({
    queryKey: ['invites'],
    queryFn: () => api<Invite[]>('GET', '/corp/invites'),
    enabled: isFinance,
  });
  const departments = useQuery({
    queryKey: ['departments'],
    queryFn: () => api<Department[]>('GET', '/corp/departments'),
    enabled: isFinance,
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['people'] });
    qc.invalidateQueries({ queryKey: ['invites'] });
  };

  const invite = useMutation({
    mutationFn: () =>
      api<{ code: string; email: string; emailSent: boolean }>(
        'POST',
        '/corp/employees/invite',
        {
          email: email.trim(),
          role: inviteRole,
          managerId: managerId || null,
        },
      ),
    onSuccess: (r) => {
      setFresh({ email: r.email, code: r.code, emailSent: r.emailSent });
      setCopied(false);
      setEmail('');
      setInviteRole('EMPLOYEE');
      setManagerId('');
      refresh();
    },
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api('DELETE', `/corp/invites/${id}`),
    onSuccess: refresh,
  });

  const update = useMutation({
    mutationFn: (v: {
      id: string;
      patch: Partial<Pick<Person, 'role' | 'managerId' | 'active' | 'departmentId'>>;
    }) => api('PATCH', `/corp/employees/${v.id}`, v.patch),
    onSuccess: () => {
      refresh();
      void qc.invalidateQueries({ queryKey: ['reports', 'by-department'] });
    },
  });

  if (me.isLoading) {
    return (
      <Screen title="People">
        <Loading />
      </Screen>
    );
  }

  if (role !== 'MANAGER' && role !== 'FINANCE_ADMIN') {
    return (
      <Screen title="People">
        <Panel>
          <Text className="text-sm text-slate-600">
            The People screen is available to managers and finance admins.
          </Text>
        </Panel>
      </Screen>
    );
  }

  const list = people.data ?? [];
  const managers = list.filter(
    (p) => p.active && (p.role === 'MANAGER' || p.role === 'FINANCE_ADMIN'),
  );
  const nameOf = (id: string | null) => list.find((p) => p.id === id)?.name ?? '';
  const departmentName = new Map((departments.data ?? []).map((department) => [department.id, department.name]));

  return (
    <Screen
      title="People"
      subtitle={
        isFinance
          ? 'Everyone in your organisation'
          : 'You and your direct reports'
      }
      onRefresh={() => {
        void people.refetch();
        if (isFinance) void invites.refetch();
        if (isFinance) void departments.refetch();
      }}
      refreshing={people.isRefetching}
    >
      <Notice error={people.error} onRetry={() => void people.refetch()} retrying={people.isFetching} />
      <Notice error={update.error ?? revoke.error} />
      {isFinance && <DepartmentPanel
        items={departments.data ?? []}
        loading={departments.isLoading}
        error={departments.error}
        onRetry={() => void departments.refetch()}
        retrying={departments.isFetching}
        onChange={() => {
          void qc.invalidateQueries({ queryKey: ['departments'] });
          void qc.invalidateQueries({ queryKey: ['people'] });
          void qc.invalidateQueries({ queryKey: ['reports', 'by-department'] });
        }}
      />}

      <Panel title={`Members (${list.length})`} icon={Users} tone="blue">
        {people.isLoading ? (
          <Loading />
        ) : (
          <View className="divide-y divide-slate-100">
            {list.map((p) => {
              const isOpen = editingMemberId === p.id;
              const assignedDepartment = p.departmentId ? departmentName.get(p.departmentId) : undefined;
              return (
                <View
                  key={p.id}
                  className={`py-3 ${p.active ? '' : 'opacity-50'}`}
                >
                  <View className="flex-row items-center gap-3">
                    <Avatar name={p.name} />
                    <View className="min-w-0 flex-1">
                      <Text
                        numberOfLines={1}
                        className="text-sm font-semibold text-slate-800"
                      >
                        {p.name}
                      </Text>
                      <Text
                        numberOfLines={1}
                        className="text-xs text-slate-500"
                      >
                        {p.email}
                        {p.managerId ? ` · reports to ${nameOf(p.managerId)}` : ''}
                      </Text>
                    </View>
                    <Text className="text-xs font-medium text-slate-500">
                      {ROLE_LABEL[p.role]}
                    </Text>
                  </View>
                  {assignedDepartment && <Text className="mt-1 text-xs text-slate-500">{assignedDepartment}</Text>}

                  {isFinance && (
                    <View className="mt-2">
                      <Pressable
                        onPress={() =>
                          setEditingMemberId(isOpen ? null : p.id)
                        }
                        className="self-start rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1"
                      >
                        <Text className="text-xs font-medium text-slate-700">
                          {isOpen ? 'Close options' : 'Manage member'}
                        </Text>
                      </Pressable>

                      {isOpen && (
                        <View className="mt-3 gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                          <Text className="text-xs font-medium text-slate-500">
                            Role
                          </Text>
                          <View className="flex-row flex-wrap gap-2">
                            {ROLES.map((r) => (
                              <Chip
                                key={r}
                                label={ROLE_LABEL[r]}
                                active={p.role === r}
                                onPress={() =>
                                  update.mutate({ id: p.id, patch: { role: r } })
                                }
                              />
                            ))}
                          </View>

                          <Text className="text-xs font-medium text-slate-500">
                            Manager
                          </Text>
                          <ScrollView
                            horizontal
                            showsHorizontalScrollIndicator={false}
                            contentContainerStyle={{ gap: 8 }}
                          >
                            <Chip
                              label="No manager"
                              active={!p.managerId}
                              onPress={() =>
                                update.mutate({
                                  id: p.id,
                                  patch: { managerId: null },
                                })
                              }
                            />
                            {managers
                              .filter((m) => m.id !== p.id)
                              .map((m) => (
                                <Chip
                                  key={m.id}
                                  label={m.name}
                                  active={p.managerId === m.id}
                                  onPress={() =>
                                    update.mutate({
                                      id: p.id,
                                      patch: { managerId: m.id },
                                    })
                                  }
                                />
                              ))}
                          </ScrollView>

                          <Text className="text-xs font-medium text-slate-500">Department</Text>
                          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                            <Chip label="Unassigned" active={!p.departmentId} onPress={() => {
                              if (!update.isPending && p.departmentId) update.mutate({ id: p.id, patch: { departmentId: null } });
                            }} />
                            {(departments.data ?? []).map((department) => (
                              <Chip key={department.id} label={department.name} active={p.departmentId === department.id} onPress={() => {
                                if (!update.isPending && p.departmentId !== department.id) {
                                  update.mutate({ id: p.id, patch: { departmentId: department.id } });
                                }
                              }} />
                            ))}
                          </ScrollView>

                          <View className="pt-1">
                            <Btn
                              label={p.active ? 'Deactivate member' : 'Activate member'}
                              variant="ghost"
                              disabled={update.isPending}
                              onPress={() =>
                                update.mutate({
                                  id: p.id,
                                  patch: { active: !p.active },
                                })
                              }
                            />
                          </View>
                        </View>
                      )}
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        )}
      </Panel>

      {isFinance && (
        <>
          <Panel title="Invite a team member" icon={UserPlus} tone="green">
            <View className="gap-3">
              <Notice error={invite.error} />
              <Field
                label="Email address"
                value={email}
                onChangeText={setEmail}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="name@company.com"
              />
              <View>
                <Text className="mb-1.5 text-xs font-medium text-slate-500">
                  Role after accepting the invite
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  {ROLES.map((r) => (
                    <Chip
                      key={r}
                      label={ROLE_LABEL[r]}
                      active={inviteRole === r}
                      onPress={() => setInviteRole(r)}
                    />
                  ))}
                </View>
              </View>
              <View>
                <Text className="mb-1.5 text-xs font-medium text-slate-500">
                  Reports to (optional)
                </Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 8 }}
                >
                  <Chip
                    label="No manager"
                    active={!managerId}
                    onPress={() => setManagerId('')}
                  />
                  {managers.map((m) => (
                    <Chip
                      key={m.id}
                      label={m.name}
                      active={managerId === m.id}
                      onPress={() => setManagerId(m.id)}
                    />
                  ))}
                </ScrollView>
              </View>
              <Btn
                label={invite.isPending ? 'Sending…' : 'Send invite'}
                icon={Mail}
                disabled={invite.isPending || !email.trim().includes('@')}
                onPress={() => invite.mutate()}
              />

              {fresh && (
                <View className="mt-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                  <Text className="text-xs text-emerald-800">
                    {fresh.emailSent
                      ? `Invite emailed to ${fresh.email}.`
                      : `Email not sent. Pass this code to ${fresh.email}:`}
                  </Text>
                  <View className="mt-2 flex-row items-center justify-between rounded-lg bg-white px-3 py-2">
                    <Text className="font-mono text-base font-bold tracking-widest text-slate-900">
                      {fresh.code}
                    </Text>
                    <Pressable
                      onPress={async () => {
                        await Clipboard.setStringAsync(fresh.code);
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
                  <Text className="mt-1.5 text-[11px] text-slate-500">
                    Shown once. It cannot be read back later.
                  </Text>
                </View>
              )}
            </View>
          </Panel>

          <Notice error={invites.error} onRetry={() => void invites.refetch()} retrying={invites.isFetching} />
          {(invites.data?.length ?? 0) > 0 && (
            <Panel title="Pending invites" icon={Mail} tone="amber">
              <View className="divide-y divide-slate-100">
                {invites.data!.map((i) => (
                  <View
                    key={i.id}
                    className="flex-row items-center justify-between gap-2 py-2.5"
                  >
                    <View className="min-w-0 flex-1">
                      <Text numberOfLines={1} className="text-sm text-slate-800">
                        {i.email}
                      </Text>
                      <Text className="text-xs text-slate-400">
                        {ROLE_LABEL[i.role]}
                      </Text>
                    </View>
                    <Pressable
                      disabled={revoke.isPending}
                      accessibilityState={{ disabled: revoke.isPending }}
                      onPress={() => Alert.alert('Revoke invite?', `The invite sent to ${i.email} will stop working.`, [
                        { text: 'Cancel', style: 'cancel' },
                        { text: 'Revoke invite', style: 'destructive', onPress: () => revoke.mutate(i.id) },
                      ])}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={`Revoke invite for ${i.email}`}
                      className="rounded-lg p-2 active:bg-rose-50"
                    >
                      <X size={16} color={colors.danger} />
                    </Pressable>
                  </View>
                ))}
              </View>
            </Panel>
          )}
        </>
      )}
    </Screen>
  );
}
