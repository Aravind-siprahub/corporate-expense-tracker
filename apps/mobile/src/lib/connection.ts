import { useEffect, useState, useSyncExternalStore } from 'react';

// Keep the background refresh indicator hidden during unusually slow requests.

let slowCount = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const markSlow = () => {
  slowCount += 1;
  emit();
};
export const markSlowDone = () => {
  slowCount = Math.max(0, slowCount - 1);
  emit();
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const snapshot = () => slowCount > 0;

/** True while at least one request has been running for more than a few seconds. */
export const useSlowConnection = () => useSyncExternalStore(subscribe, snapshot, snapshot);

/** When the current wait began: app launch, or the last time the person pressed Retry. */
let waitStart = Date.now();
export const restartWait = () => {
  waitStart = Date.now();
};

/** Milliseconds the person has waited since launch (or the last Retry), updating every second while `active`. */
export function useWaitElapsedMs(active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return Math.max(0, now - waitStart);
}
