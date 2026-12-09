import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { MIN } from '../lib/time';
import { confirmDialog } from '../lib/confirm';
import { focusDialogOpener } from '../lib/dialogFocus';
import { KINDS, KIND_LABEL } from '../state/defaults';
import { isFlowFocus, pendingSegments, segmentDuration, settingsForProject, targetOf } from '../state/selectors';
import { useFastClock, useStore } from '../state/store';
import type { Kind, ProjectTimerRules } from '../state/types';
import { ColorField } from './ColorField';
import { Dialog } from './DialogFrame';
import { NumberField } from './NumberField';
import { ProjectProgramSettings } from './ProjectProgramSettings';
import { MAX_IDLE_SECONDS, projectIdleSeconds } from '../lib/idleTracking';
import { supportsProgramTracking } from '../lib/programTracking';
import { Select } from './Select';

type FieldErrorKey = 'name' | 'minutes' | 'focusMin' | 'shortMin' | 'longMin' | 'longEvery' | 'idleSeconds' | 'form';

function parseStrictInt(value: string, min: number, max: number): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

export function ProjectSettingsDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  useLocale();
  const { state, dispatch, resetTimer, toast, savedToast } = useStore();
  const project = state.projects.find(p => p.id === projectId);
  const example = state.timers.find(t => t.projectId === projectId);
  const id = useId();
  const now = useFastClock();
  const pending = example ? segmentDuration(pendingSegments(example, now, isFlowFocus(example) ? Infinity : targetOf(example, state.settings, state.projects) ?? Infinity)) : 0;
  const [name, setName] = useState(project?.name ?? '');
  const [color, setColor] = useState(project?.color ?? '#EE5D52');
  const [track, setTrack] = useState(example?.track ?? true);
  const [trackTouched, setTrackTouched] = useState(false);
  const [kind, setKind] = useState<Kind>(example?.kind ?? project?.timerKind ?? 'pomodoro');
  const [minutes, setMinutes] = useState(String(example?.kind === 'countdown' ? example.duration / MIN : project?.countdownMin ?? 15));
  const initial = { ...settingsForProject(state.settings, projectId, state.projects), ...example?.pomodoro };
  const [times, setTimes] = useState({ focusMin: String(initial.focusMin), shortMin: String(initial.shortMin), longMin: String(initial.longMin), longEvery: String(initial.longEvery) });
  const [autoBreak, setAutoBreak] = useState(initial.autoStartBreak);
  const [autoFocus, setAutoFocus] = useState(initial.autoStartFocus);
  const [flow, setFlow] = useState(project?.flow ?? example?.flow ?? false);
  const [captureLaps, setCaptureLaps] = useState(project?.captureStopwatchLaps === true);
  const [idlePause, setIdlePause] = useState(project?.idlePause ?? false);
  const [idleSeconds, setIdleSeconds] = useState(String(projectIdleSeconds(project)));
  const [errors, setErrors] = useState<Partial<Record<FieldErrorKey, string>>>({});
  const [original] = useState({ color, kind, minutes, times, autoBreak, autoFocus, flow, idlePause, idleSeconds, captureLaps });
  const draft = JSON.stringify([name, color, track, kind, minutes, times, autoBreak, autoFocus, flow, idlePause, idleSeconds, captureLaps]);
  const [originalDraft] = useState(draft);
  const closing = useRef(false);
  const clearError = (key: FieldErrorKey) => {
    setErrors(prev => (prev[key] || prev.form ? { ...prev, [key]: undefined, form: undefined } : prev));
  };
  const confirmDiscard = () => confirmDialog({
    title: tr("프로젝트 설정을 저장하지 않고 닫을까요?"),
    message: tr("이름과 타이머 설정의 변경 내용은 저장되지 않아요. 이미 적용한 프로그램 선택은 유지돼요."),
    confirmLabel: tr("저장하지 않고 닫기"),
  });
  const close = async () => {
    if (closing.current) return;
    closing.current = true;
    try {
      if (draft !== originalDraft && !await confirmDiscard()) return;
      onClose();
    } finally { closing.current = false; }
  };
  const handleReset = async () => {
    if (!example) return;
    if (draft !== originalDraft && !await confirmDiscard()) return;
    resetTimer(example.id);
    onClose();
  };
  if (!project) return null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const nextErrors: Partial<Record<FieldErrorKey, string>> = {};
    const trimmedName = name.trim();
    if (!trimmedName) nextErrors.name = tr("프로젝트 이름을 입력해 주세요.");

    const modeChanged = kind !== original.kind;
    let countdownMin: number | null = null;
    if (kind === 'countdown' && (modeChanged || minutes !== original.minutes)) {
      countdownMin = parseStrictInt(minutes, 1, 1440);
      if (countdownMin === null) nextErrors.minutes = tr("타이머 시간은 1~1440분 사이로 입력해 주세요.");
    }

    let timerRules: ProjectTimerRules | null = null;
    if (kind === 'pomodoro') {
      const focusMin = parseStrictInt(times.focusMin, 1, 180);
      const shortMin = parseStrictInt(times.shortMin, 1, 60);
      const longMin = parseStrictInt(times.longMin, 1, 120);
      const longEvery = parseStrictInt(times.longEvery, 1, 12);
      if (focusMin === null) nextErrors.focusMin = tr("집중 시간은 1~180분 사이로 입력해 주세요.");
      if (shortMin === null) nextErrors.shortMin = tr("짧은 휴식은 1~60분 사이로 입력해 주세요.");
      if (longMin === null) nextErrors.longMin = tr("긴 휴식은 1~120분 사이로 입력해 주세요.");
      if (longEvery === null) nextErrors.longEvery = tr("작업 횟수는 1~12회 사이로 입력해 주세요.");
      if (focusMin !== null && shortMin !== null && longMin !== null && longEvery !== null) {
        timerRules = { focusMin, shortMin, longMin, longEvery, autoStartBreak: autoBreak, autoStartFocus: autoFocus };
      }
    }

    let parsedIdleSeconds: number | null = null;
    if (idlePause) {
      parsedIdleSeconds = parseStrictInt(idleSeconds, 1, MAX_IDLE_SECONDS);
      if (parsedIdleSeconds === null) nextErrors.idleSeconds = tr("대기 시간은 1~7200초 사이로 입력해 주세요.");
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }

    setErrors({});
    const saved = dispatch({ type: 'updateProject', id: project.id, now: Date.now(), patch: {
      name: trimmedName,
      ...(color !== original.color ? { color } : {}),
      ...(modeChanged ? { timerKind: kind } : {}),
      ...(kind === 'stopwatch' && captureLaps !== original.captureLaps ? { captureStopwatchLaps: captureLaps } : {}),
      // Do not clamp legacy durations or replace per-timer rules during a rename.
      ...(kind === 'countdown' && countdownMin !== null && (modeChanged || minutes !== original.minutes) ? { countdownMin } : {}),
      ...(kind === 'pomodoro' && timerRules && (modeChanged || JSON.stringify(times) !== JSON.stringify(original.times) || autoBreak !== original.autoBreak || autoFocus !== original.autoFocus) ? { timerRules } : {}),
      ...(kind === 'pomodoro' && (modeChanged || flow !== original.flow) ? { flow } : {}),
      ...(idlePause !== original.idlePause || (idlePause && idleSeconds !== original.idleSeconds) ? {
        idlePause,
        ...(idlePause && parsedIdleSeconds !== null ? { idleTimeoutSec: parsedIdleSeconds, idleTimeoutMin: undefined } : {}),
      } : {}),
    } });
    if (!saved) {
      setErrors({ form: tr("저장 실패") });
      toast(tr("저장 실패"));
      return;
    }
    if (example && example.track !== track && !dispatch({ type: 'updateTimer', id: example.id, now: Date.now(), patch: { track } })) {
      setErrors({ form: tr("저장 실패") });
      toast(tr("저장 실패"));
      return;
    }
    onClose();
    void savedToast(tr("프로젝트 설정을 저장했어요"));
  };
  return <Dialog title={tr("{0} 프로젝트 설정", project.name)} onClose={() => void close()} className="settings-dialog">
    <div className="dialog-form">
      <form id={id} className="project-timer-settings" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor={`${id}-name`}>{tr("프로젝트 이름")}</label>
          <input
            className="text-input"
            id={`${id}-name`}
            value={name}
            aria-invalid={Boolean(errors.name) || undefined}
            onChange={e => { setName(e.target.value); clearError('name'); }}
            maxLength={60}
          />
          {errors.name && <p className="field-error" role="alert">{errors.name}</p>}
        </div>
        <div className="field-row">
          <span className="lbl">{tr("프로젝트 색상")}</span>
          <ColorField
            className="color-dot"
            label={tr("프로젝트 색상")}
            tip={tr("색 바꾸기")}
            value={color}
            onChange={(next) => { setColor(next); clearError('form'); }}
          >
            <span className="color-dot-face" style={{ background: color }} aria-hidden="true" />
          </ColorField>
        </div>
        <div className="field"><label htmlFor={`${id}-mode`}>{tr("측정 방식")}</label>
          <Select id={`${id}-mode`} value={kind} onChange={value => { setKind(value as Kind); setErrors({}); if (!trackTouched) setTrack(value !== 'countdown'); }} options={KINDS.map(value => ({ value, label: KIND_LABEL[value] }))} />
        </div>
        {kind === 'countdown' && <div className="field"><label htmlFor={`${id}-minutes`}>{tr("타이머 시간(분)")}</label>
          <NumberField
            id={`${id}-minutes`}
            label={tr("타이머 시간(분)")}
            min={1}
            max={1440}
            value={minutes}
            aria-invalid={Boolean(errors.minutes) || undefined}
            onChange={value => { setMinutes(value); clearError('minutes'); }}
          />
          {errors.minutes && <p className="field-error" role="alert">{errors.minutes}</p>}
        </div>}
        {kind === 'pomodoro' &&
          <div className="preset-fields">{([
            ['focusMin', tr("집중(분)"), 180], ['shortMin', tr("짧은 휴식(분)"), 60], ['longMin', tr("긴 휴식(분)"), 120], ['longEvery', tr("작업 횟수(회)"), 12],
          ] as const).map(([key, label, max]) => <div className="field" key={key}>
            <label htmlFor={`${id}-${key}`}>{label}</label>
            <NumberField
              id={`${id}-${key}`}
              label={label}
              min={1}
              max={max}
              value={times[key]}
              aria-invalid={Boolean(errors[key]) || undefined}
              onChange={value => { setTimes(previous => ({ ...previous, [key]: value })); clearError(key); }}
            />
            {errors[key] && <p className="field-error" role="alert">{errors[key]}</p>}
          </div>)}</div>}
        {kind === 'pomodoro' && <p className="muted">{tr("집중 1번이 작업 1회예요. 설정한 작업 횟수를 채우면 긴 휴식으로 넘어가요.")}</p>}
        <div className="settings-options">
          {kind === 'stopwatch' && <label className="check-row"><input type="checkbox" checked={captureLaps}
            onChange={e => setCaptureLaps(e.target.checked)} />{tr("타임 인증에 랩 시간 포함")}</label>}
          {kind === 'pomodoro' && <>
            <label className="check-row"><input type="checkbox" checked={autoBreak} onChange={e => setAutoBreak(e.target.checked)} />{tr("휴식 자동 시작")}</label>
            <label className="check-row"><input type="checkbox" checked={autoFocus} onChange={e => setAutoFocus(e.target.checked)} />{tr("집중 자동 시작")}</label>
            <label className="check-row"><input type="checkbox" checked={flow} onChange={e => setFlow(e.target.checked)} />{tr("초과 집중 · 휴식할 때까지 계속 측정")}</label>
          </>}
          <label className="check-row"><input type="checkbox" checked={track} onChange={e => { setTrack(e.target.checked); setTrackTouched(true); }} />{tr("측정한 시간을 기록 화면에 남기기")}</label>
          {!track && <p className="muted">{tr("끄면 이 프로젝트 타이머는 시간을 재기만 하고 기록과 통계에는 넣지 않아요.")}</p>}
        </div>
        <p className="muted">{tr("방식·타이머 길이 변경 시 현재 기록을 저장하고 정지합니다. 집중·휴식 시간 변경은 다음 단계부터 적용됩니다.")}</p>
        <section className="project-idle-settings settings-stack" aria-labelledby={`${id}-idle-heading`}>
          <div className="settings-section-head">
            <h3 id={`${id}-idle-heading`}>{tr("입력이 없으면 자동 정지")}</h3>
            <p className="muted" id={`${id}-idle-help`}>{tr("마우스·키보드 입력이 설정한 시간 동안 없으면 측정을 멈춰요. 다시 입력하면 자동으로 이어가요. 수동 일시정지와 뽀모도로 휴식에는 적용하지 않아요.")}</p>
          </div>
          <div className="field-row">
            <span className="lbl" id={`${id}-idle-label`}>{tr("무입력 자동 정지")}</span>
            <span className="idle-toggle-control"><span aria-hidden="true">{idlePause ? 'ON' : 'OFF'}</span>
              <button type="button" className="toggle" role="switch" aria-checked={idlePause}
                aria-labelledby={`${id}-idle-label`} aria-describedby={`${id}-idle-help`}
                disabled={!supportsProgramTracking && !idlePause} onClick={() => { setIdlePause(!idlePause); clearError('idleSeconds'); }}><span /></button>
            </span>
          </div>
          {idlePause && <div className="field"><label htmlFor={`${id}-idle-seconds`}>{tr("입력 없이 대기할 시간(초)")}</label>
            <NumberField
              id={`${id}-idle-seconds`}
              label={tr("입력 없이 대기할 시간(초)")}
              min={1}
              max={MAX_IDLE_SECONDS}
              value={idleSeconds}
              aria-invalid={Boolean(errors.idleSeconds) || undefined}
              onChange={value => { setIdleSeconds(value); clearError('idleSeconds'); }}
            />
            {errors.idleSeconds && <p className="field-error" role="alert">{errors.idleSeconds}</p>}
            <p className="muted">{tr("1초 단위로 설정해요. 대기 시간이 지난 시점부터 시간을 더하지 않아요.")}</p>
          </div>}
          {!supportsProgramTracking && <p className="muted">{tr("Windows 앱에서 사용할 수 있어요. 이 환경에서 측정하려면 무입력 자동 정지를 꺼 주세요.")}</p>}
        </section>
        {errors.form && <p className="field-error" role="alert">{errors.form}</p>}
      </form>
      <ProjectProgramSettings project={project} />
      <div className="dialog-foot" style={{ flexWrap: 'wrap' }}>
        {example && <>
          <button type="button" className="btn" onClickCapture={focusDialogOpener} onClick={() => void handleReset()}>{tr("초기화")}</button>
          {pending > 0 && <button type="button" className="btn danger" onClickCapture={focusDialogOpener} onClick={async () => {
            if (!await confirmDialog({ title: tr("미확정 시간을 버릴까요?"), message: tr("현재 측정 시간을 기록하지 않고 초기화합니다."), confirmLabel: tr("시간 버리기"), tone: 'danger' })) return;
            if (!dispatch({ type: 'discardTimer', id: example.id, now: Date.now() })) {
              setErrors({ form: tr("저장 실패") });
              toast(tr("저장 실패"));
              return;
            }
            onClose();
            await savedToast(tr("미확정 시간을 버렸어요"));
          }}>{tr("시간 버리기")}</button>}
        </>}
        <span className="spacer" />
        <button type="button" className="btn" onClick={() => void close()}>{tr("취소")}</button>
        <button type="submit" form={id} className="btn accent">{tr("완료")}</button>
      </div>
    </div>
  </Dialog>;
}
