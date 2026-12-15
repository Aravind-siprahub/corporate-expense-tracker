import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { House, LogOut } from 'lucide-react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useSession } from '../session';
import { Btn, Notice, Panel, Screen, colors } from '../ui';
import { RefField, type InputRef } from './AuthScreen';

/**
 * Shown to a signed-in user who is not in an organisation yet.
 * There is no self-service company sign-up: employees join with the verification code from their invite email.
 */
export function OnboardingScreen({ name }: { name: string }) {
  const qc = useQueryClient();
  const { signOut } = useSession();
  const [code, setCode] = useState('');
  const [invalid, setInvalid] = useState(false);
  const codeRef = useRef<InputRef>(null);

  const join = useMutation({
    mutationFn: () => api('POST', '/corp/invites/accept', { code: code.trim() }),
    onSuccess: () => qc.invalidateQueries(),
  });
  const submit = () => {
    if (join.isPending) return;
    if (code.trim().length < 6 || code.trim().length > 20) {
      setInvalid(true);
      codeRef.current?.focus();
      return;
    }
    join.mutate();
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.page }}>
      <Screen
        title={`Welcome, ${name}`}
        subtitle="Join your organisation with the verification code from your invite email. Your finance team sends the invite."
      >
        <Panel title="Join with a verification code" icon={House} tone="green">
          <View className="gap-3">
            <Notice error={join.error} />
            <RefField
              ref={codeRef}
              label="Verification code"
              value={code}
              onChangeText={(t) => { setCode(t.toUpperCase()); setInvalid(false); join.reset(); }}
              editable={!join.isPending}
              placeholder="ABCD-2345"
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={20}
              textContentType="oneTimeCode"
              autoComplete="one-time-code"
              returnKeyType="done"
              onSubmitEditing={submit}
            />
            {invalid && <Notice error="Enter the verification code from your invite email." />}
            <Text className="text-xs text-slate-500">
              Use the 8-character code from the email, and sign in with the same email address the invite was sent to.
            </Text>
            <Btn
              label={join.isPending ? 'Checking…' : 'Join organisation'}
              onPress={submit}
              disabled={join.isPending}
            />
          </View>
        </Panel>
        <Btn variant="ghost" label="Log out" icon={LogOut} onPress={signOut} />
      </Screen>
    </SafeAreaView>
  );
}
