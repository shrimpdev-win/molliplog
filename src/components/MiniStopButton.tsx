import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useStore } from '../state/store';
import { workElapsed } from '../state/selectors';
import type { Timer } from '../state/types';
import { Icon } from './Icon';

/** Stop and commit the current work without opening the details panel. */
export function MiniStopButton({ timer, now, compact = false }: { timer: Timer; now: number; compact?: boolean }) {
  useLocale();
  const { dispatch, resetTimer, savedToast } = useStore();
  const records = timer.track && (timer.kind !== 'pomodoro' || timer.phase === 'focus');
  const label = records ? tr("정지하고 기록에 저장") : tr("정지");
  return <button className={'mini-btn mini-stop' + (compact ? '' : ' mini-labelled')} aria-label={label} title={label}
    disabled={!timer.running && workElapsed(timer, now) < 1000} onClick={async () => {
      if (timer.kind === 'stopwatch') {
        dispatch({ type: 'saveStopwatch', id: timer.id, now: Date.now() });
        await savedToast(records ? tr("작업 시간을 저장했어요") : tr("타이머를 중지했어요"));
      } else {
        resetTimer(timer.id);
        // If reset settles an expired phase, also stop the automatically started next phase.
        dispatch({ type: 'pause', id: timer.id, now: Date.now() });
      }
    }}><Icon name="stop" size={compact ? 14 : 16} />{!compact && <span>{tr("정지")}</span>}</button>;
}
