import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import type { Timer } from '../state/types';
import { Digits } from './Digits';
export { useSplitClock } from './useSplitClock';

/** 미니 모드 시계. 스탑워치는 눌러서 누적/구간을 바꾸고, 어느 쪽인지 작게 적는다. */
export function SplitClock({ timer, clock, sizeBasis = clock, split, onToggle }: { timer: Timer; clock: string; sizeBasis?: string; split: boolean; onToggle: () => void }) {
  useLocale();
  // 구간/누적을 바꿔도 글자 크기가 달라지지 않게 더 긴 쪽(누적)을 기준으로 정한다.
  const cls = 'mini-clock' + (sizeBasis.length > 5 ? ' long' : '') + (sizeBasis.length > 8 ? ' extra-long' : '');
  if (timer.kind !== 'stopwatch') {
    return <span className={cls} aria-label={timer.name + ' ' + clock} data-tauri-drag-region><Digits text={clock} /></span>;
  }
  const label = split ? tr("구간") : tr("누적");
  return (
    <button type="button" className={cls + ' mini-clock-toggle'} onClick={onToggle}
      aria-label={tr("{0} {1} {2}, 누르면 {3} 시간으로 전환", timer.name, label, clock, split ? tr("누적") : tr("구간"))}
      title={tr("{0} 시간 (눌러서 {1} 보기)", label, split ? tr("누적") : tr("구간"))}>
      <span className="mini-clock-digits"><Digits text={clock} /></span>
      <span className="mini-clock-tag" aria-hidden="true">{label}</span>
    </button>
  );
}
