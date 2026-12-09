import { useEffect, useState } from 'react';
import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { toggleTimer, useStore } from '../state/store';
import type { Timer } from '../state/types';
import { Icon } from './Icon';
import { MiniStopButton } from './MiniStopButton';
import { useTimeProof } from './useTimeProof';

export function MiniControls({ timer, now, compact = false }: { timer: Timer; now: number; compact?: boolean }) {
  useLocale();
  const { dispatch } = useStore();
  const proof = useTimeProof();
  const [captured, setCaptured] = useState(false);
  useEffect(() => {
    if (!captured) return;
    const timeout = setTimeout(() => setCaptured(false), 1800);
    return () => clearTimeout(timeout);
  }, [captured]);
  const playLabel = timer.running ? tr("일시정지") : tr("시작");
  const labelled = compact ? '' : ' mini-labelled';
  const lap = timer.kind === 'stopwatch';
  const lapTitle = timer.laps.length ? tr("랩 (L)") + tr(" · 랩 {0}개", timer.laps.length) : tr("랩 (L)");
  return <div className={'mini-actions' + (lap ? ' has-lap' : '')}>
    <button className={'mini-btn primary' + labelled} aria-label={playLabel} title={playLabel} disabled={timer.kind === 'countdown' && timer.duration === 0} onClick={() => toggleTimer(dispatch, timer)}>
      <Icon name={timer.running ? 'pause' : 'play'} size={16} strokeWidth={2.5} />
      {!compact && <span>{playLabel}</span>}
    </button>
    <MiniStopButton timer={timer} now={now} compact={compact} />
    <button className={'mini-btn' + labelled} aria-label={tr("타임 인증 캡처")} title={tr("시간과 캐릭터를 PNG로 저장")} disabled={proof.busy} aria-busy={proof.busy} onClick={async () => { if (await proof.save(timer)) setCaptured(true); }}>
      <Icon name={captured ? 'check' : 'camera'} size={16} />{!compact && <span>{captured ? tr("저장됨") : tr("캡처")}</span>}
    </button>
    {lap && <button className={'mini-btn mini-lap' + labelled} aria-label={tr("랩 기록")} title={lapTitle} disabled={!timer.running} onClick={() => dispatch({ type: 'lap', id: timer.id, now: Date.now() })}>
      <Icon name="lap" size={16} strokeWidth={2.2} />{!compact && <span>{tr("랩")}</span>}
    </button>}
  </div>;
}
