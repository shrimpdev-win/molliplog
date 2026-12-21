import { tr, localized } from '../i18n';
import { useLocale } from '../i18n/react';
import { GlobalShortcutSettings } from './GlobalShortcutSettings';
import { useEffect, useId, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import { invoke } from '../lib/native';
import { confirmDialog } from '../lib/confirm';
import { focusDialogOpener } from '../lib/dialogFocus';
import { unlockAudio } from '../lib/sound';
import { emitSoundEvent } from '../lib/soundEvents';
import { readJsonBackup } from '../lib/dataJobs';
import { isDesktopApp, notificationPermission, requestNotificationPermission, supportsNotifications } from '../lib/platform';
import { useCsvExport } from './useCsvExport';
import { useJsonBackup } from './useJsonBackup';
import { pad } from '../lib/time';
import { clamp, uid } from '../lib/util';
import { isTextReadable } from '../lib/theme';
import { ACCENTS, initialData, PROJECT_COLORS } from '../state/defaults';
import { toData } from '../state/reducer';
import { useStore } from '../state/store';
import type { Project, Settings, ThemeMode } from '../state/types';
import { ColorField } from './ColorField';
import { TextColorSettings } from './TextColorSettings';
import { CharacterSettings } from './CharacterSettings';
import { SoundSettings } from './SoundSettings';
import { BackgroundSettings } from './BackgroundSettings';
import { MiniLayoutSettings } from './MiniLayoutSettings';
import { CaptureSettings } from './CaptureSettings';
import { Icon } from './Icon';
import { Character } from './Character';
import { DataManagement } from './DataManagement';
import { usePanels } from './PanelOptions';
import { NumberField } from './NumberField';
import { Select } from './Select';
import { ProjectSettingsDialog } from './ProjectSettingsDialog';
import { ProjectRemoveDialog } from './ProjectRemoveDialog';
import { SettingsNavigation } from './SettingsNavigation';
import { LanguageSettings } from './LanguageSettings';
import { UpdateSettings } from './UpdateNotice';
import './SettingsView.css';

const THEMES: { id: ThemeMode; label: string }[] = localized([
  { id: 'light', label: '라이트' },
  { id: 'dark', label: '다크' },
  { id: 'system', label: '시스템' },
]);

export function SettingsView() {
  useLocale();
  const { state, dispatch, toast, restoreBackup } = useStore();
  const csv = useCsvExport();
  const json = useJsonBackup();
  const importJob = useRef<AbortController | null>(null);
  const [reading, setReading] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const s = state.settings;
  const set = (patch: Partial<Settings>) => dispatch({ type: 'settings', patch });
  const ids = { sound: useId() };
  const customAccent = !ACCENTS.some((a) => a.color.toLowerCase() === s.accent.toLowerCase());
  const fileRef = useRef<HTMLInputElement>(null);
  const importOpener = useRef<HTMLButtonElement>(null);
  const [focusProjectId, setFocusProjectId] = useState<string | null>(null);
  const [notifyState, setNotifyState] = useState<NotificationPermission>('default');
  useEffect(() => {
    let mounted = true;
    const refresh = () => { void notificationPermission().then((permission) => {
      if (mounted) setNotifyState(previous => isDesktopApp && permission === 'default' && previous === 'denied' ? previous : permission);
    }); };
    const visible = () => { if (!document.hidden) refresh(); };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', visible);
    return () => { mounted = false; window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', visible); };
  }, []);
  useEffect(() => () => { importJob.current?.abort(); importJob.current = null; }, []);

  const stamp = () => {
    const d = new Date();
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  };

  const exportJson = () => {
    void json.send(`molliplog-backup-${stamp()}.json`, toData(state));
  };

  const exportCsv = () => {
    void csv.send(`molliplog-${stamp()}.csv`, { format: 'sessions', sessions: state.sessions, projects: state.projects, from: -Infinity, to: Infinity });
  };

  const importJson = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    importJob.current?.abort();
    const controller = new AbortController(); importJob.current = controller;
    setReading(true);
    setImportError(null);
    try {
      const data = await readJsonBackup(file, controller.signal);
      if (controller.signal.aborted) return;
      setReading(false);
      if (!(await confirmDialog({ title: tr("백업 파일로 바꿀까요?"), message: tr("지금 있는 타이머 · 기록 · 설정을 파일 내용으로 바꿔요. 현재 내용을 보관하려면 먼저 백업 내보내기를 해 주세요."), confirmLabel: tr("불러오기"), returnFocus: importOpener.current })) || controller.signal.aborted) return;
      if (await restoreBackup(data)) {
        setImportError(null);
        toast(tr("백업을 불러왔어요"));
      }
    } catch (error) {
      if (!controller.signal.aborted) setImportError(error instanceof Error ? error.message : tr("백업 파일을 읽지 못했어요"));
    } finally {
      if (importJob.current === controller) { importJob.current = null; setReading(false); }
    }
  };

  const addProject = () => {
    const color = PROJECT_COLORS[state.projects.length % PROJECT_COLORS.length];
    const id = uid();
    dispatch({ type: 'addProject', project: { id, name: tr("새 프로젝트"), color } });
    setFocusProjectId(id);
  };

  return (
    <section className="card page settings-page" aria-labelledby="settings-h">
      <div className="page-head">
        <h1 id="settings-h">{tr("설정")}</h1>
      </div>
      <SettingsNavigation />
      <div className="settings-grid">
        <div className="settings-column">
        <LanguageSettings />
        <div className="panel">
          <h2 id="appearance-settings">{tr("모양")}</h2>
          <div className="field-row">
            <span className="lbl">{tr("밝기")}</span>
            <div className="seg" role="group" aria-label={tr("밝기")}>
              {THEMES.map((t) => (
                <button key={t.id} className="seg-btn" aria-pressed={s.theme === t.id} onClick={() => {
                  // 직접 고른 글자색이 새 밝기에서 읽기 어려우면(예: 흰 글자 + 라이트) 자동 글자색으로 돌린다
                  const dark = t.id === 'dark' || (t.id === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
                  const unreadable = !!s.textColor && !isTextReadable(s.textColor, dark);
                  set({ theme: t.id, ...(unreadable ? { textColor: '' } : {}) });
                  if (unreadable) toast(tr("밝기에 맞춰 글자색을 자동으로 바꿨어요"));
                }}>
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <TextColorSettings />
          <div className="field-col">
            <span className="lbl">{tr("테마 색 · 몰리 색도 같이 바뀌어요")}</span>
            <div className="theme-pick">
              <Character mood="cheer" size={64} className="theme-molly" />
              <div className="swatches" role="group" aria-label={tr("테마 색")}>
                {ACCENTS.map((a) => (
                  <button
                    key={a.color}
                    aria-pressed={s.accent.toLowerCase() === a.color.toLowerCase()}
                    className="swatch-chip"
                    onClick={() => set({ accent: a.color })}
                  >
                    <span className="swatch" style={{ background: a.color }} aria-hidden="true" />
                    {a.name}
                  </button>
                ))}
                <ColorField
                  className={'swatch-chip accent-custom' + (customAccent ? ' custom' : '')}
                  label={tr("테마 색 직접 고르기")}
                  value={s.accent}
                  onChange={(accent) => set({ accent })}
                >
                  <span className="swatch color-pick-face" style={customAccent ? { background: s.accent } : undefined} aria-hidden="true" />
                  {tr("직접 선택")}</ColorField>
              </div>
            </div>
          </div>
        </div>

        <div className="panel">
          <h2 id="startup-settings">{tr("실행")}</h2>
          <div className="field-row">
            <span className="lbl">{tr("시작 모드")}</span>
            <div className="seg" role="group" aria-label={tr("시작 모드")}>
              {([{ id: 'normal', label: tr("일반 모드") }, { id: 'mini', label: tr("미니 모드") }] as const).map((mode) => (
                <button key={mode.id} className="seg-btn" aria-pressed={(s.startupMode ?? 'normal') === mode.id} onClick={() => set({ startupMode: mode.id })}>
                  {mode.label}
                </button>
              ))}
            </div>
          </div>
          <p className="muted">{tr("앱을 다시 실행하면 선택한 모드로 시작해요. 미니 모드는 아래에서 고른 디자인을 사용해요.")}</p>
          <AutostartRow />
        </div>

        <BackgroundSettings />
        <CharacterSettings />
        <SoundSettings>
          <ToggleRow
            label={tr("끝날 때 소리")}
            checked={s.sound}
            onChange={(v) => {
              set({ sound: v });
              if (v) {
                unlockAudio();
                emitSoundEvent('focusComplete');
              }
            }}
          />
          <div className="field-row">
            <span className="lbl">{tr("완료 알림음")}</span>
            <button
              className="btn small"
              onClick={() => {
                unlockAudio();
                emitSoundEvent('focusComplete');
              }}
            >
              {tr("완료 알림음 재생")}</button>
          </div>
          <div className="field-row">
            <label className="lbl" htmlFor={ids.sound}>{tr("집중 배경 소리")}</label>
            <Select id={ids.sound} className="compact" value={s.focusSound ?? 'off'} onChange={(value) => {
              unlockAudio();
              set({ focusSound: value as Settings['focusSound'] });
            }} options={[
              { value: 'off', label: tr("끄기") }, { value: 'rain', label: tr("빗소리") },
              { value: 'pink', label: tr("핑크노이즈") }, { value: 'fire', label: tr("장작불") },
            ]} />
          </div>
          {(s.focusSound ?? 'off') !== 'off' && <label className="field range-field">
            <span className="range-head"><span>{tr("배경 소리 크기")}</span><b>{Math.round((s.focusVolume ?? 0.3) * 100)}%</b></span>
            <input type="range" className="cute-range" min={0} max={1} step={0.05} value={s.focusVolume ?? 0.3}
              aria-valuetext={`${Math.round((s.focusVolume ?? 0.3) * 100)}%`}
              style={{ '--fill': `${Math.round((s.focusVolume ?? 0.3) * 100)}%` } as CSSProperties}
              onChange={(e) => set({ focusVolume: Number(e.target.value) })} />
          </label>}
          <p className="muted">{tr("배경 소리는 집중 타이머가 실행 중일 때만 재생돼요.")}</p>
        </SoundSettings>
        <MiniLayoutSettings />
        <CaptureSettings />

        <div className="panel">
          <h2 id="project-settings">{tr("프로젝트")}</h2>
          {state.projects.map((p, index) => (
            <ProjectRow key={p.id} project={p} canDelete={state.projects.length > 1} autoFocus={focusProjectId === p.id} index={index} />
          ))}
          <button className="btn" onClick={addProject}>
            <Icon name="plus" size={13} strokeWidth={2.4} />
            {tr("프로젝트 추가")}</button>
        </div>

        <div className="panel">
          <h2 id="shortcut-settings">{tr("단축키")}</h2>
          <dl className="keys">
            <dt><kbd>Space</kbd></dt>
            <dd>{tr("지금 타이머 시작 · 일시정지")}</dd>
            <dt><kbd>L</kbd></dt>
            <dd>{tr("스톱워치 랩")}</dd>
            <dt><kbd>M</kbd></dt>
            <dd>{tr("미니 모드")}</dd>
          </dl>
        </div>
        <div className="panel" id="display-settings">
          <h2>{tr("화면 표시")}</h2>
          <DisplaySettings />
        </div>
        </div>
        <div className="settings-column">
        <div className="panel">
          <h2 id="notification-settings">{tr("목표 · 알림")}</h2>
          <NumberRow
            label={tr("하루 목표")}
            unit={tr("시간")}
            value={s.dailyGoalMin / 60}
            min={0.5}
            max={24}
            step={0.5}
            onChange={(v) => set({ dailyGoalMin: Math.round(v * 60) })}
          />
          {supportsNotifications && (
            <div className="field-row">
              <span className="lbl">{tr("시스템 알림 권한")}</span>
              {notifyState === 'default' ? (
                <button
                  className="btn small"
                  onClick={async () => {
                    try {
                      const result = await requestNotificationPermission();
                      setNotifyState(result);
                      toast(result === 'granted' ? tr("시스템 알림을 켰어요") : tr("알림이 허용되지 않았어요"));
                    } catch { toast(tr("이 환경에서는 시스템 알림을 사용할 수 없어요")); }
                  }}
                >
                  {tr("허용하기")}</button>
              ) : (
                <span className="permission-state" data-state={notifyState}>{notifyState === 'granted' ? tr("허용됨") : tr("차단됨")}</span>
              )}
            </div>
          )}
          {supportsNotifications && notifyState === 'denied' && <p className="muted" role="status">
            {tr("{0}{1}이 화면으로 돌아오면 권한을 다시 확인해요.", isDesktopApp ? tr("Windows 설정 → 시스템 → 알림에서 몰입로그 알림을 켜 주세요.") : tr("브라우저 주소창의 사이트 정보 → 사이트 설정 → 알림에서 허용으로 바꿔 주세요."), ' ')}</p>}
          {supportsNotifications && <ToggleRow label={tr("타이머가 끝나면 시스템 알림")} checked={s.notifications !== false && notifyState !== 'denied'}
            disabled={notifyState === 'denied'} onChange={(notifications) => set({ notifications })} />}
          {isDesktopApp && <>
            <ToggleRow label={tr("닫을 때 트레이로 보내기")} checked={s.closeToTray === true} onChange={(closeToTray) => set({ closeToTray })} />
            <ToggleRow label={tr("전역 단축키")} checked={s.globalShortcuts === true} onChange={(globalShortcuts) => set({ globalShortcuts })} />
            <GlobalShortcutSettings enabled={s.globalShortcuts === true} toggle={s.globalShortcutToggle}
              mini={s.globalShortcutMini} onChange={(patch) => set(patch)} />
          </>}
        </div>

        <div className="panel" id="backup-transfer" tabIndex={-1}>
          <h2>{tr("수동 백업")}</h2>
          <p className="muted">{tr("현재 기록과 설정을 파일로 저장하고, 저장한 파일을 불러올 수 있어요. CSV는 표 프로그램에서 볼 기록 목록이에요.")}</p>
          <div className="btn-row">
            <button className="btn" disabled={json.busy} onClick={exportJson}>
              <Icon name="download" size={13} />
              {tr("백업 내보내기")}</button>
            <button ref={importOpener} className="btn" disabled={reading} onClickCapture={focusDialogOpener} onClick={() => { setImportError(null); fileRef.current?.click(); }}>
              <Icon name="upload" size={13} />
              {tr("백업 불러오기")}</button>
            <button className="btn" disabled={csv.busy} onClick={exportCsv}>
              {tr("CSV 내보내기")}</button>
            {csv.busy && <><span role="status">{tr("CSV를 만들고 있어요…")}</span><button className="btn" onClick={csv.cancel}>{tr("내보내기 취소")}</button></>}
            {json.busy && <><span role="status">{tr("백업 파일을 만들고 있어요…")}</span><button className="btn" onClick={json.cancel}>{tr("백업 내보내기 취소")}</button></>}
            {reading && <><span role="status">{tr("백업 파일을 확인하고 있어요…")}</span><button className="btn" onClick={() => importJob.current?.abort()}>{tr("백업 읽기 취소")}</button></>}
          </div>
          {csv.error && <p role="alert">{csv.error}</p>}
          {json.error && <p role="alert">{json.error}</p>}
          {importError && <p role="alert" className="settings-error">{importError}</p>}
          <input ref={fileRef} type="file" accept="application/json,.json" aria-label={tr("기록 백업 파일")} hidden onChange={importJson} />
          <div className="danger-zone">
            <div className="settings-section-head">
              <h3>{tr("초기화")}</h3>
              <p className="muted">{tr("타이머 · 기록 · 프로젝트 · 설정을 처음 상태로 돌려요. 되돌릴 수 없으니 먼저 백업해 주세요.")}</p>
            </div>
            <button
              className="btn danger"
              onClickCapture={focusDialogOpener}
              onClick={async () => {
                if (await confirmDialog({
                  title: tr("기록과 설정을 초기화할까요?"),
                  message: `${tr("타이머 · 기록 · 프로젝트 · 설정을 처음 상태로 돌립니다. 필요한 자료는 먼저 백업해 주세요. 캐릭터와 구글 드라이브 사본은 그대로 남습니다.")} ${tr("이 기기의 배경·사운드팩·구글 연결과 자동 실행 설정은 그대로 남습니다.")}`,
                  confirmLabel: tr("초기화하기"),
                  tone: 'danger',
                })) {
                  if (await restoreBackup(initialData())) toast(tr("처음 상태로 돌렸어요"));
                }
              }}
            >
              {tr("기록 · 설정 초기화")}</button>
          </div>
        </div>

        <DataManagement />
        <UpdateSettings />
        </div>
      </div>
    </section>
  );
}

function NumberRow({
  label,
  unit,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
}) {
  useLocale();
  const id = useId();
  const formatted = String(Number(value.toFixed(2)));
  const [text, setText] = useState(formatted);
  const dirty = useRef(false);
  useEffect(() => {
    setText(formatted);
    dirty.current = false;
  }, [formatted]);

  const commit = () => {
    if (!dirty.current) return;
    dirty.current = false;
    const n = Number(text);
    if (text.trim() === '' || !Number.isFinite(n)) {
      setText(formatted);
      return;
    }
    const v = clamp(Math.round(n / step) * step, min, max);
    setText(String(v));
    if (v !== value) onChange(v);
  };

  return (
    <div className="field-row">
      <label htmlFor={id}>{label}</label>
      <span className="num-wrap">
        <NumberField
          id={id}
          className="compact"
          label={label}
          inputMode="decimal"
          min={min}
          max={max}
          step={step}
          value={text}
          onChange={(next) => { dirty.current = true; setText(next); }}
          onCommit={(next) => {
            const v = clamp(Number(next), min, max);
            dirty.current = false;
            if (v !== value) onChange(v);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        <span className="unit">{unit}</span>
      </span>
    </div>
  );
}

/** 기록 분석 항목과 캐릭터 사용을 다른 설정과 같은 스위치 줄로 나눠 보여 준다 */
function DisplaySettings() {
  useLocale();
  const [panels, setPanel] = usePanels();
  const analysis = [['kpis', tr("핵심 수치")], ['charts', tr("기간 차트")], ['breakdown', tr("프로젝트·도구별 비율")], ['insights', tr("인사이트")]] as const;
  return <>
    <section className="settings-stack display-group">
      <div className="settings-section-head">
        <h3>{tr("자세한 분석에 보일 항목")}</h3>
        <p className="muted">{tr("기록 화면의 '자세한 분석'을 열었을 때 보여요.")}</p>
      </div>
      {analysis.map(([key, label]) => <ToggleRow key={key} label={label} checked={panels[key]} onChange={value => setPanel(key, value)} />)}
    </section>
    <section className="settings-stack display-group">
      <div className="settings-section-head">
        <h3>{tr("캐릭터")}</h3>
        <p className="muted">{tr("끄면 타이머와 화면에 표시되는 몰리와 캐릭터를 숨겨요.")}</p>
      </div>
      <ToggleRow label={tr("캐릭터 표시")} checked={panels.character} onChange={value => setPanel('character', value)} />
    </section>
  </>;
}

function formatAutostartError(error: unknown): string {
  const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  const trimmed = raw.trim();
  if (!trimmed) return tr("자동 실행 설정을 저장하지 못했어요.");
  const rawPattern = /\(os error\s+\d+\)|\b(?:win32|hresult|regsetvalue\w*|regdeletevalue\w*|regopenkey\w*|regcreatekey\w*|regqueryvalue\w*|access is denied|permission denied|error_[a-z0-9_]+)\b/i;
  if (rawPattern.test(trimmed)) {
    const prefix = trimmed.split(/:\s+/)[0]?.trim() ?? '';
    if (prefix.length >= 2 && !/^[a-z]:/i.test(prefix) && !/[\\/]/.test(prefix) && !rawPattern.test(prefix)) return prefix;
    return tr("자동 실행 설정을 저장하지 못했어요.");
  }
  return trimmed;
}

/** Windows 로그인 시 자동 실행. 실제 상태는 레지스트리에 있으므로 앱 설정이 아니라 시스템에서 읽고 쓴다. */
function AutostartRow() {
  useLocale();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // 상태를 읽지 못하면 스위치를 말없이 잠그지 않고 이유와 다시 확인 버튼을 보여 준다
  const [readFailed, setReadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  useEffect(() => {
    if (!isDesktopApp) return;
    let alive = true;
    setReadFailed(false);
    invoke<boolean>('autostart_get').then(v => { if (alive) setOn(v); }).catch(() => { if (alive) { setOn(null); setReadFailed(true); } });
    return () => { alive = false; };
  }, [attempt]);
  if (!isDesktopApp || !/Win/i.test(navigator.platform)) return null;
  return <>
    <ToggleRow label={tr("윈도우 시작 시 자동 실행")} checked={on === true} disabled={busy || (on === null && !error)} onChange={v => {
      if (busy) return;
      setBusy(true);
      setError('');
      invoke<boolean>('autostart_set', { enabled: v })
        .then(value => { if (aliveRef.current) { setOn(value); setReadFailed(false); } })
        .catch(e => { if (aliveRef.current) setError(formatAutostartError(e)); })
        .finally(() => { if (aliveRef.current) setBusy(false); });
    }} />
    {readFailed && on === null && !error && <div className="autostart-error">
      <p className="settings-error" role="alert">{tr("자동 실행 상태를 확인하지 못했어요.")}</p>
      <button type="button" className="btn small" disabled={busy} onClick={() => setAttempt(value => value + 1)}>{tr("다시 확인")}</button>
    </div>}
    {error && <p className="settings-error" role="alert">{error}</p>}
  </>;
}

function ToggleRow({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  useLocale();
  const id = useId();
  return (
    <div className="field-row">
      <span className="lbl" id={id}>
        {label}
      </span>
      <button className="toggle" role="switch" aria-checked={checked} aria-labelledby={id} disabled={disabled} onClick={() => onChange(!checked)}>
        <span />
      </button>
    </div>
  );
}

function ProjectRow({ project, canDelete, autoFocus, index }: { project: Project; canDelete: boolean; autoFocus: boolean; index: number }) {
  useLocale();
  const { dispatch } = useStore();
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(project.name);
  const [removing, setRemoving] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  useEffect(() => {
    if (autoFocus) { inputRef.current?.focus(); inputRef.current?.select(); }
  }, [autoFocus]);
  useEffect(() => {
    setName(project.name);
  }, [project.name]);

  const commit = () => {
    const n = name.trim();
    if (n && n !== project.name) {
      const next = n.slice(0, 60);
      setName(next);
      dispatch({ type: 'updateProject', id: project.id, patch: { name: next } });
    }
    else setName(project.name);
  };

  return (
    <div className="proj-row">
      <ColorField
        className="color-dot"
        label={tr("{0} 색", project.name)}
        tip={tr("색 바꾸기")}
        value={project.color}
        onChange={(color) => dispatch({ type: 'updateProject', id: project.id, patch: { color } })}
      >
        <span className="color-dot-face" style={{ background: project.color }} aria-hidden="true" />
      </ColorField>
      <input
        ref={inputRef}
        className="text-input"
        autoComplete="off"
        aria-label={tr("{0} 프로젝트 이름 {1}", project.name, index + 1)}
        value={name}
        maxLength={60}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      <button className="icon-btn" aria-label={tr("{0} 프로젝트 설정", project.name)} data-tip={tr("측정 방식 · 프로그램 설정")}
        onClickCapture={focusDialogOpener} onClick={() => setConfiguring(true)}><Icon name="settings" size={14} /></button>
      <button
        className="icon-btn"
        aria-label={tr("{0} 삭제", project.name)}
        disabled={!canDelete}
        onClickCapture={focusDialogOpener} onClick={() => setRemoving(true)}
      >
        <Icon name="trash" size={14} />
      </button>
      {removing && <ProjectRemoveDialog project={project} onClose={() => setRemoving(false)} />}
      {configuring && <ProjectSettingsDialog projectId={project.id} onClose={() => setConfiguring(false)} />}
    </div>
  );
}
