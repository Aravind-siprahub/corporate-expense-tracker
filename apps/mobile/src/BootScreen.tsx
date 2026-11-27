import { ActivityIndicator, Image, Text, View } from 'react-native';
import { Btn, colors } from './ui';
import { useWaitElapsedMs } from './lib/connection';
import { hideSplash } from './lib/splash';
import { WAKING_MESSAGE, waitStage } from './lib/waiting';

/** Same size as the native splash image (app.json: expo-splash-screen imageWidth), so the logo does not move or resize. */
const LOGO_SIZE = 288;

/**
 * Shown while the app has nothing to show yet (restoring the login, loading the account, or waiting for a sleeping server).
 * The official logo sits in the centre exactly where the native splash screen drew it, so the hand-over is seamless, and
 * it stays until the app is ready. After 15 seconds it explains that the free server is waking up; after 40 seconds it offers
 * a Retry button. If the request failed outright it says so and offers Retry (and Log out). Never a blank screen.
 */
export function BootScreen({ error, onRetry, onLogout }: { error?: string | null; onRetry?: () => void; onLogout?: () => void }) {
  const elapsed = useWaitElapsedMs(!error);
  const stage = waitStage(elapsed);
  const showRetry = !!onRetry && (!!error || stage === 'retry');

  return (
    <View style={{ flex: 1, backgroundColor: colors.page, alignItems: 'center', justifyContent: 'center' }}>
      <Image
        source={require('../assets/splash-icon.png')}
        style={{ width: LOGO_SIZE, height: LOGO_SIZE }}
        resizeMode="contain"
        accessibilityLabel="Expense Tracker"
        // The logo is on screen: the native splash can go now (also hides if the image somehow fails to load).
        onLoadEnd={hideSplash}
      />
      {/* Below the logo, without moving it. */}
      <View
        accessibilityLiveRegion="polite"
        className="items-center gap-3 px-6"
        style={{ position: 'absolute', left: 0, right: 0, top: '50%', marginTop: LOGO_SIZE / 2 + 8 }}
      >
        {error ? (
          <Text className="text-center text-sm font-medium text-rose-700">{error}</Text>
        ) : (
          <View className="flex-row items-center gap-2">
            <ActivityIndicator size="small" color={colors.primary} />
            <Text className="text-sm text-slate-600">{stage === 'normal' ? 'Loading your account…' : WAKING_MESSAGE}</Text>
          </View>
        )}
        {!error && stage === 'retry' ? <Text className="text-center text-xs text-slate-500">Still trying. You can retry now, or keep waiting.</Text> : null}
        {showRetry ? (
          <View className="mt-1 w-full max-w-xs gap-2">
            <Btn label="Retry" onPress={onRetry!} />
            {error && onLogout ? <Btn label="Log out" variant="ghost" onPress={onLogout} /> : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}
