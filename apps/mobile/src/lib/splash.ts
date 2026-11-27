import * as SplashScreen from 'expo-splash-screen';

// The native splash screen (the logo on the soft blue background) stays up until our own loading screen has drawn
// the same logo in the same place, so there is never a blank frame in between. This file is imported first thing
// at start-up (see App.tsx) so the splash is held before anything else runs.

let hidden = false;

SplashScreen.setOptions({ duration: 250, fade: true });
SplashScreen.preventAutoHideAsync().catch(() => undefined);

/** Hide the native splash screen. Safe to call more than once. */
export function hideSplash() {
  if (hidden) return;
  hidden = true;
  SplashScreen.hideAsync().catch(() => undefined);
}
