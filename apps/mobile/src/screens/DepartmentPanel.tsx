import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { useMutation } from '@tanstack/react-query';
import { Building2 } from 'lucide-react-native';
import { api } from '../lib/api';
import type { Department } from '../lib/types';
import { Btn, Field, Loading, Notice, Panel } from '../ui';

export function DepartmentPanel({ items, loading, error, onChange, onRetry, retrying }: {
  items: Department[];
  loading: boolean;
  error: unknown;
  onChange: () => void;
  onRetry: () => void;
  retrying: boolean;
}) {
  const [editor, setEditor] = useState<{ id?: string; name: string; costCentre: string } | null>(null);
  const save = useMutation({
    mutationFn: (form: NonNullable<typeof editor>) => api(
      form.id ? 'PATCH' : 'POST',
      form.id ? `/corp/departments/${form.id}` : '/corp/departments',
      { name: form.name.trim(), costCentre: form.costCentre.trim() || null },
    ),
    onSuccess: () => { setEditor(null); onChange(); },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api('DELETE', `/corp/departments/${id}`),
    onSuccess: onChange,
  });
  const busy = save.isPending || remove.isPending;

  return (
    <Panel title="Departments" icon={Building2} tone="blue">
      <View className="gap-2">
        <Notice error={error} onRetry={onRetry} retrying={retrying} />
        <Notice error={save.error ?? remove.error} />
        {loading && <Loading />}
        {!loading && !error && !items.length && <Text className="text-sm text-slate-500">No departments yet.</Text>}
        {items.map((item) => (
          <View key={item.id} className="flex-row flex-wrap items-center gap-2 border-b border-slate-100 py-2">
            <View className="min-w-24 flex-1">
              <Text className="font-semibold text-slate-800">{item.name}</Text>
              {item.costCentre && <Text className="text-xs text-slate-500">{item.costCentre}</Text>}
            </View>
            <Btn label="Edit" variant="ghost" disabled={busy} onPress={() => {
              save.reset();
              setEditor({ id: item.id, name: item.name, costCentre: item.costCentre ?? '' });
            }} />
            <Btn label="Delete" variant="ghost" disabled={busy || !!editor} onPress={() => {
              Alert.alert('Delete department?', `Members in ${item.name} will become unassigned.`, [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Delete', style: 'destructive', onPress: () => remove.mutate(item.id) },
              ]);
            }} />
          </View>
        ))}
        {editor ? (
          <>
            <Field label="Department name" value={editor.name} maxLength={100} onChangeText={(name) => setEditor({ ...editor, name })} />
            <Field label="Cost centre (optional)" value={editor.costCentre} maxLength={50} onChangeText={(costCentre) => setEditor({ ...editor, costCentre })} />
            <Btn label="Save department" disabled={busy || !editor.name.trim()} onPress={() => save.mutate(editor)} />
            <Btn label="Cancel" variant="ghost" disabled={busy} onPress={() => { save.reset(); setEditor(null); }} />
          </>
        ) : (
          <Btn label="Add department" variant="ghost" disabled={busy} onPress={() => {
            save.reset();
            setEditor({ name: '', costCentre: '' });
          }} />
        )}
      </View>
    </Panel>
  );
}
