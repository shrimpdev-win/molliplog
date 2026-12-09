import { useSyncExternalStore } from 'react';

/** 스탑워치 시간 표시(누적/구간). 큰 창과 미니 모드가 같은 값을 공유한다. */
let showSplit = false;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

export function useSplitClock(): [boolean, () => void] {
  const value = useSyncExternalStore(subscribe, () => showSplit, () => false);
  return [value, () => { showSplit = !showSplit; listeners.forEach((fn) => fn()); }];
}
