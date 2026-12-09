import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useRef, useState } from 'react';
import { confirmDialog } from '../lib/confirm';
import { useTimeProof } from './useTimeProof';
import { focusDialogOpener } from '../lib/dialogFocus';
import { supportsProgramTracking } from '../lib/programTracking';
import { MIN, countdownClock, durationKo, elapsedClock, timeOfDay } from '../lib/time';
import { KIND_LABEL } from '../state/defaults';
import { displayClock, waitingText, isProgramWaiting, isFlowFocus, pendingSegments, segmentDuration, settingsForProject, targetOf, workElapsed } from '../state/selectors';
import { toggleTimer, useFastClock, useStore } from '../state/store';
import type { Phase, Timer } from '../state/types';
import { Digits } from './Digits';
import { useSplitClock } from './useSplitClock';
import { Icon } from './Icon';
import { TimerCharacter } from './Character';
import { Ring, TimerVisual } from './Ring';
import { Select } from './Select';
import { ProjectSettingsDialog } from './ProjectSettingsDialog';
import { ProjectRemoveDialog } from './ProjectRemoveDialog';
import { PROJECT_COLORS } from '../state/defaults';
import { uid } from '../lib/util';
export function TimerView({ timer }: { timer: Timer }) {
  useLocale();
  const { setMini } = useStore();
  const proof = useTimeProof();
  const [configuring, setConfiguring] = useState(false);
  return (
    <div className="tv">
      <h1 className="sr-only">{timer.name}</h1>
      <div className="tv-head">
        <div className="tv-title">
          <span className={'kind-badge ' + timer.kind}>
            <Icon name={timer.kind} size={13} strokeWidth={2.4} />
            {KIND_LABEL[timer.kind]}
          </span>
        </div>
        <div className="tv-actions">
          <ProjectSelect timer={timer} configuring={configuring} onConfiguringChange={setConfiguring} />
        </div>
      </div>
      <div className="tv-body">
        {timer.kind === 'pomodoro' && <PomodoroPanel timer={timer} onOpenSettings={() => setConfiguring(true)} />}
        {timer.kind === 'stopwatch' && <StopwatchPanel timer={timer} onOpenSettings={() => setConfiguring(true)} />}
        {timer.kind === 'countdown' && <CountdownPanel timer={timer} onOpenSettings={() => setConfiguring(true)} />}
      </div>
      <div className="tv-foot">
        <div className="tv-foot-actions">
        <button className="tv-proof" disabled={proof.busy} aria-busy={proof.busy} onClick={() => void proof.save(timer)}><Icon name="download" size={14} /> {proof.busy ? tr("이미지 저장 중…") : tr("타임 인증")}</button>
        <button className="tv-mini" onClick={() => setMini(true)} data-tip={tr("작은 창으로 띄워요 (M)")}>
          <Icon name="mini" size={14} /> {tr(" 미니 모드")}</button>
        </div>
      </div>
    </div>
  );
}

function TimerStatusExtras({ timer, onOpenSettings, inDetails = false }: { timer: Timer; onOpenSettings: () => void; inDetails?: boolean }) {
  useLocale();
  const { dispatch } = useStore();
  const canBypassGate = !supportsProgramTracking && isProgramWaiting(timer);
  const trackOff = !timer.track;
  if (!canBypassGate && !trackOff) return null;
  return (
    <div className={'timer-extra-status' + (inDetails ? ' in-details' : '')}>
      {canBypassGate && (
        <button
          type="button"
          className="btn small"
          onClick={() => dispatch({ type: 'start', id: timer.id, now: Date.now(), ignoreGate: true })}
        >
          {tr("이 기기에서 바로 측정")}
        </button>
      )}
      {trackOff && (
        <button
          type="button"
          className="track-off-badge"
          title={tr("끄면 이 프로젝트 타이머는 시간을 재기만 하고 기록과 통계에는 넣지 않아요.")}
          onClickCapture={focusDialogOpener}
          onClick={onOpenSettings}
        >
          {tr("기록 안 함")}
        </button>
      )}
    </div>
  );
}

/** Switch to the selected project's own timer; never reattribute the current work. */
export function ProjectSelect({
  timer,
  configuring: controlledConfiguring,
  onConfiguringChange,
}: {
  timer: Timer;
  configuring?: boolean;
  onConfiguringChange?: (open: boolean) => void;
}) {
  useLocale();
  const { state, dispatch } = useStore();
  const [internalConfiguring, setInternalConfiguring] = useState(false);
  const configuring = controlledConfiguring ?? internalConfiguring;
  const setConfiguring = onConfiguringChange ?? setInternalConfiguring;
  const [removingId, setRemovingId] = useState<string | null>(null);
  const project = state.projects.find(p => p.id === timer.projectId);
  const removing = state.projects.find(p => p.id === removingId);
  const runningOthers = state.timers.filter(t => t.running && t.projectId !== timer.projectId);
  const addProject = () => {
    const color = PROJECT_COLORS[state.projects.length % PROJECT_COLORS.length];
    dispatch({ type: 'addProject', project: { id: uid(), name: tr("새 프로젝트"), color } });
    // 이름은 바로 고칠 수 있게 프로젝트 설정 창을 연다.
    setConfiguring(true);
  };
  return (
    <div className="project-control">
    <Select
      className="chip"
      label={tr("프로젝트")}
      value={timer.projectId}
      options={state.projects.map((p) => ({ value: p.id, label: p.name, color: p.color }))}
      onChange={(projectId) => dispatch({ type: 'selectProject', id: projectId })}
      onRemove={state.projects.length > 1 ? setRemovingId : undefined}
      removeLabel={(option) => tr("{0} 프로젝트 삭제", option.label)}
      footer={{ label: tr("새 프로젝트"), onClick: addProject }}
    />
    <button className="icon-btn" aria-label={tr("{0} 프로젝트 설정", project?.name ?? tr("현재"))} data-tip={tr("프로젝트 설정")} onClickCapture={focusDialogOpener} onClick={() => setConfiguring(true)}><Icon name="settings" size={15} /></button>
    {runningOthers.length > 0 && (
      <span
        className="dot project-running-dot"
        aria-hidden="true"
        title={`${tr("실행 중")}: ${runningOthers.map(t => t.name).join(', ')}`}
      />
    )}
    {configuring && <ProjectSettingsDialog projectId={timer.projectId} onClose={() => setConfiguring(false)} />}
    {removing && <ProjectRemoveDialog project={removing} onClose={() => setRemovingId(null)} />}
    </div>
  );
}

function MainButton({ timer, started }: { timer: Timer; started: boolean }) {
  useLocale();
  const { dispatch } = useStore();
  return (
    <button className="primary-btn" disabled={timer.kind === 'countdown' && timer.duration === 0} onClick={() => toggleTimer(dispatch, timer)}>
      <Icon name={timer.running ? 'pause' : 'play'} size={18} strokeWidth={3.4} />
      <span>{timer.running ? tr("일시정지") : started ? tr("계속하기") : tr("시작")}</span>
    </button>
  );
}

/** 이번 세트의 토마토 하나. 끝낸 것 · 지금 하는 것 · 남은 것 */
function Tomato({ state }: { state: 'done' | 'now' | 'empty' }) {
  useLocale();
  return (
    <svg className={'tomato ' + state} width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <path className="tomato-body" d="M12 6.5c4.8 0 8 3 8 7s-3.4 7-8 7-8-3-8-7 3.2-7 8-7z" />
      <path className="tomato-stem" d="M12 7V4.6" />
      <path className="tomato-leaf" d="M12.3 6.4c1.6-1.8 3.8-2.1 5.4-1.3-.9 1.8-3.4 2.6-5.4 1.3z" />
      <path className="tomato-leaf" d="M11.7 6.6c-1.3-1.5-3.2-1.8-4.5-1 .8 1.5 2.8 2.2 4.5 1z" />
    </svg>
  );
}

function PomodoroPanel({ timer, onOpenSettings }: { timer: Timer; onOpenSettings: () => void }) {
  useLocale();
  const { state, dispatch, resetTimer, toast, savedToast } = useStore();
  const timersRef = useRef(state.timers);
  timersRef.current = state.timers;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const now = useFastClock();
  const s = { ...settingsForProject(state.settings, timer.projectId, state.projects), ...timer.pomodoro };
  const total = targetOf(timer, s) ?? 0;
  const worked = workElapsed(timer, now);
  const progress = total > 0 ? Math.min(1, worked / total) : 0;
  const started = worked > 0;
  const overtime = isFlowFocus(timer) && worked >= total;

  const label = isProgramWaiting(timer) ? waitingText(timer) : overtime ? (timer.running ? tr("초과 집중 중!") : tr("초과 집중 잠깐 멈춤")) : timer.running
    ? timer.phase === 'focus' ? tr("집중하는 중!") : tr("푹 쉬는 중")
    : started ? tr("잠깐 멈춤") : timer.phase === 'focus' ? tr("시작해 볼까요?") : tr("쉬어 갈까요?");
  const sub =
    timer.phase !== 'focus'
      ? tr("숨 고르기 · {0}분", Math.round(total / MIN))
      : started ? worked < MIN ? tr("방금 시작했어요") : tr("{0}분 집중했어요", Math.floor(worked / MIN)) : tr("{0}분 집중", Math.round(total / MIN));

  // 지금 세트에서 끝낸 집중 수. 긴 휴식 중에는 세트를 다 채운 것으로 본다
  const done = timer.phase === 'long' && timer.round > 0 && timer.round % s.longEvery === 0 ? s.longEvery : timer.round % s.longEvery;
  const current = timer.phase === 'focus' ? done + 1 : done;

  const phases: { id: Phase; label: string }[] = [
    { id: 'focus', label: tr("집중 {0}분", timer.phase === 'focus' ? total / MIN : s.focusMin) },
    { id: 'short', label: tr("짧은 휴식 {0}분", timer.phase === 'short' ? total / MIN : s.shortMin) },
    { id: 'long', label: tr("긴 휴식 {0}분", timer.phase === 'long' ? total / MIN : s.longMin) },
  ];

  const pick = async (phase: Phase) => {
    if (phase === timer.phase) return;
    if (timer.phase === 'focus' && worked >= MIN && !(await confirmDialog({
      title: tr("단계를 바꿀까요?"),
      message: timer.track ? tr("지금까지 집중한 시간을 기록하고 단계를 바꿔요.") : tr("기록 꺼짐 상태라 작업 기록에는 포함되지 않아요."),
      confirmLabel: tr("바꾸기"),
    }))) return;
    dispatch({ type: 'setPhase', id: timer.id, phase, now: Date.now() });
  };

  const resetAll = async () => {
    if (!await confirmDialog({
      title: tr("뽀모도로를 완전 초기화할까요?"),
      message: tr("현재 시간과 작업 회차를 초기화하고 첫 번째 집중을 시작 전 상태로 돌려요. {0} 기존 기록과 프로젝트 설정은 유지돼요.", timer.track ? tr("지금까지 측정한 집중 시간은 기록에 저장해요.") : tr("기록 꺼짐 상태의 측정 시간은 저장하지 않아요.")),
      confirmLabel: tr("완전 초기화"),
    })) return;
    if (dispatch({ type: 'resetPomodoro', id: timer.id, now: Date.now() })) {
      await savedToast(tr("작업 1회차 · 시작 전으로 완전 초기화했어요"));
    }
  };

  return (
    <>
      <Ring progress={progress} label={tr("진행률 {0}퍼센트", Math.round(progress * 100))} bubble={label}>
        <TimerCharacter timer={timer} className="ring-molly" />
        <span className="ring-clock" data-long={total >= 60 * MIN || undefined}>
          <Digits text={displayClock(timer, s, now)} />
        </span>
        <span className="ring-sub" title={sub}>{sub}</span>
      </Ring>
      <div className="controls">
        <button className="round-btn" aria-label={tr("현재 단계 초기화")} data-tip={tr("현재 단계만 처음으로")} onClickCapture={focusDialogOpener} onClick={() => resetTimer(timer.id)}>
          <Icon name="reset" size={20} strokeWidth={2.4} />
        </button>
        <MainButton timer={timer} started={started} />
        <button
          className="round-btn"
          aria-label={isFlowFocus(timer) ? tr("집중 마치고 휴식") : tr("다음 단계로 건너뛰기")}
          data-tip={isFlowFocus(timer) ? tr("집중 마치고 휴식") : tr("다음 단계로")}
          onClickCapture={focusDialogOpener}
          onClick={async () => {
            if (timer.phase === 'focus' && !timer.track && worked >= MIN && !(await confirmDialog({
              title: tr("건너뛸까요?"),
              message: tr("기록하지 않는 타이머라 지금까지 집중한 시간이 사라져요."),
              confirmLabel: tr("건너뛰기"),
              tone: 'danger',
            }))) return;
            const at = Date.now();
            const snapshot = timer;
            const elapsedAtSkip = workElapsed(snapshot, at);
            const wasTrackedFocus = snapshot.phase === 'focus' && snapshot.track && elapsedAtSkip >= MIN && elapsedAtSkip < total;
            if (!dispatch({ type: 'skip', id: snapshot.id, now: at })) return;
            if (wasTrackedFocus) {
              toast(tr("이 단계를 건너뛰었어요"), {
                label: tr("되돌리기"),
                run: () => {
                  const undoNow = Date.now();
                  if (!mountedRef.current) {
                    // 패널 언마운트 이후에는 timersRef가 스테일이므로 진행 중 타이머를 덮어쓸 수 있는 setPhase를 호출하지 않는다
                    dispatch({ type: 'restoreTimer', timer: snapshot, resetAt: at, now: undoNow });
                    return;
                  }
                  const current = timersRef.current.find((t) => t.id === snapshot.id);
                  if (!current || current.running || current.elapsed > 0 || current.sessionStart !== null || current.round !== snapshot.round) return;
                  if (current.phase !== snapshot.phase) dispatch({ type: 'setPhase', id: snapshot.id, phase: snapshot.phase, now: undoNow });
                  dispatch({ type: 'restoreTimer', timer: snapshot, resetAt: at, now: undoNow });
                },
              });
            }
          }}
        >
          <Icon name="skip" size={20} strokeWidth={2.4} />
        </button>
      </div>
      <div className="pomodoro-details">
        <TimerStatusExtras timer={timer} onOpenSettings={onOpenSettings} inDetails />
        <div className="seg" role="group" aria-label={tr("단계")}>
          {phases.map((p) => (
            <button key={p.id} className="seg-btn" aria-pressed={p.id === timer.phase} onClickCapture={focusDialogOpener} onClick={() => pick(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="dots" data-many={s.longEvery > 6 || undefined}>
          <span>
            {tr("작업 {0} / {1}", Math.min(Math.max(current, 1), s.longEvery), s.longEvery)}</span>
          <span className="tomatoes">
            {Array.from({ length: s.longEvery }, (_, i) => (
              <Tomato key={i} state={i < done ? 'done' : i === done && timer.phase === 'focus' ? 'now' : 'empty'} />
            ))}
          </span>
          <button className="pomodoro-reset btn" onClickCapture={focusDialogOpener} onClick={() => void resetAll()}>
            <Icon name="reset" size={14} />{tr("완전 초기화")}</button>
        </div>
      </div>
    </>
  );
}

function StopwatchPanel({ timer, onOpenSettings }: { timer: Timer; onOpenSettings: () => void }) {
  useLocale();
  const { dispatch, savedToast } = useStore();
  const now = useFastClock();
  const worked = workElapsed(timer, now);
  const laps = timer.laps;
  const lastLap = laps.length ? laps[laps.length - 1] : 0;
  const [showSplit, toggleSplit] = useSplitClock();
  const bubble = isProgramWaiting(timer) ? waitingText(timer) : timer.running ? tr("기록하는 중!") : worked > 0 ? tr("잠깐 멈춤") : tr("시작해 볼까요?");

  const save = async () => {
    const at = Date.now();
    const ms = segmentDuration(pendingSegments(timer, at));
    if (!dispatch({ type: 'saveStopwatch', id: timer.id, now: at })) return;
    const undo = { label: tr("되돌리기"), run: () => dispatch({ type: 'restoreTimer', timer, resetAt: at, now: Date.now() }) };
    const message = !timer.track
      ? tr("초기화했어요 · 이 타이머는 기록하지 않아요")
      : ms > 0
        ? tr("기록에 저장했어요 · {0}", durationKo(ms))
        : tr("타이머를 중지했어요");
    await savedToast(message, undo);
  };

  return (
    <>
      <TimerVisual bubble={bubble} className="sw-summary">
        <div className="sw-stage">
        <div className="sw-center">
          <TimerCharacter timer={timer} className="sw-molly" />
        <button
          type="button"
          className={'sw-clock sw-clock-toggle' + (elapsedClock(worked).length > 6 ? ' sw-wide' : '')}
          onClick={toggleSplit}
          aria-label={showSplit ? tr("구간 시간 표시 중, 누르면 누적 시간으로 전환") : tr("누적 시간 표시 중, 누르면 구간 시간으로 전환")}
          title={showSplit ? tr("구간 시간 (눌러서 누적 보기)") : tr("누적 시간 (눌러서 구간 보기)")}
        >
          <Digits text={elapsedClock(showSplit ? worked - lastLap : worked)} />
        </button>
        <div className="sw-sub">
          {showSplit && tr("구간 {0} · ", laps.length + 1)}{timer.sessionStart !== null ? tr("{0} 시작", timeOfDay(timer.sessionStart)) : tr("시작하면 시간을 기록해요")}{laps.length > 0 && tr(" · 랩 {0}개", laps.length)}
        </div>
        </div>
        </div>
      </TimerVisual>
      <div className="sw-actions">
        <div className="controls">
          <button
            className="round-btn"
            aria-label={tr("랩 기록")}
            data-tip={tr("랩 (L)")}
            disabled={!timer.running}
            onClick={() => dispatch({ type: 'lap', id: timer.id, now: Date.now() })}
          >
            <Icon name="lap" size={19} strokeWidth={2.4} />
          </button>
          <MainButton timer={timer} started={worked > 0} />
          <button className="round-btn" aria-label={tr("멈추고 기록에 저장")} data-tip={tr("기록에 저장")} disabled={worked < 1000} onClick={save}>
            <Icon name="stop" size={17} strokeWidth={2.4} />
          </button>
        </div>
      </div>
      {laps.length > 0 ? (
        <div className="laps">
          <TimerStatusExtras timer={timer} onOpenSettings={onOpenSettings} inDetails />
          <table aria-label={tr("랩 기록")}>
            <thead><tr><th scope="col">{tr("랩")}</th><th scope="col">{tr("누적")}</th><th scope="col">{tr("구간")}</th></tr></thead>
            <tbody>
            <tr className="current">
              <th scope="row">{tr("랩 ")}{laps.length + 1}<span className="lap-status">{timer.running ? tr("진행 중") : tr("일시정지")}</span></th>
              <td className="lap-total">{elapsedClock(worked)}</td>
              <td>{elapsedClock(worked - lastLap)}</td>
            </tr>
            {laps
              .map((at, i) => ({ n: i + 1, at, split: at - (i > 0 ? laps[i - 1] : 0) }))
              .reverse()
              .map((l) => (
                <tr key={l.n}>
                  <th scope="row">{tr("랩 {0}", l.n)}</th>
                  <td className="lap-total">{elapsedClock(l.at)}</td>
                  <td>{elapsedClock(l.split)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <TimerStatusExtras timer={timer} onOpenSettings={onOpenSettings} />
      )}
    </>
  );
}

function CountdownPanel({ timer, onOpenSettings }: { timer: Timer; onOpenSettings: () => void }) {
  useLocale();
  const { resetTimer } = useStore();
  const now = useFastClock();
  const worked = workElapsed(timer, now);
  const total = timer.duration;
  const progress = total > 0 ? Math.min(1, worked / total) : 0;
  const started = worked > 0;
  const countdownSub = total > 0 ? tr("{0} 타이머", durationKo(total)) : tr("시간을 정해 주세요");
  const label = isProgramWaiting(timer) ? waitingText(timer) : timer.running ? tr("째깍째깍") : started ? tr("잠깐 멈춤") : total === 0 ? tr("프로젝트 설정에서 시간을 정해 주세요") : tr("시작해 볼까요?");

  return (
    <>
      <Ring progress={progress} label={tr("진행률 {0}퍼센트", Math.round(progress * 100))} bubble={label}>
        <TimerCharacter timer={timer} className="ring-molly" />
        <span className="ring-clock" data-long={total >= 60 * MIN || undefined}>
          <Digits text={countdownClock(total - worked)} />
        </span>
        <span className="ring-sub" title={countdownSub}>{countdownSub}</span>
      </Ring>
      <div className="controls">
        <button className="round-btn" aria-label={tr("초기화")} data-tip={tr("처음으로")} onClickCapture={focusDialogOpener} onClick={() => resetTimer(timer.id)}>
          <Icon name="reset" size={20} strokeWidth={2.4} />
        </button>
        <MainButton timer={timer} started={started} />
      </div>
      <TimerStatusExtras timer={timer} onOpenSettings={onOpenSettings} />
    </>
  );
}
