import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useId, useRef, useState } from 'react';
import { listRunningPrograms, supportsProgramTracking, type RunningProgram } from '../lib/programTracking';
import { includesProgram, selectedPrograms, sameProgram, validProgram } from '../lib/focusProgram';
import { useStore } from '../state/store';
import type { Project } from '../state/types';
import { Select } from './Select';
import { Icon } from './Icon';

export function ProjectProgramSettings({ project }: { project: Project }) {
  useLocale();
  const { dispatch } = useStore();
  const id = useId();
  const [programs, setPrograms] = useState<RunningProgram[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [manual, setManual] = useState('');
  const [adding, setAdding] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const selected = selectedPrograms(project);
  const monitoring = project.programMonitoring ?? selected.length > 0;
  const autoStart = monitoring && project.autoStartOnProgramLaunch === true;
  const rows = [...selected, ...(adding || !selected.length ? [''] : [])];
  const focusRow = (index: number) => requestAnimationFrame(() => {
    const fields = listRef.current?.querySelectorAll<HTMLSelectElement>('select');
    fields?.[Math.min(index, fields.length - 1)]?.focus();
  });
  const refresh = async () => {
    setBusy(true); setError('');
    try { setPrograms(await listRunningPrograms()); }
    catch { setError(tr("프로그램 목록을 읽지 못했어요. 다시 불러오거나 실행 파일 이름을 입력해 주세요.")); }
    finally { setBusy(false); }
  };
  useEffect(() => { if (supportsProgramTracking) void refresh(); }, []);
  const apply = (focusPrograms: string[]) => {
    dispatch({ type: 'updateProject', id: project.id, now: Date.now(), patch: { focusPrograms,
      ...(!focusPrograms.length ? { programMonitoring: false, autoStartOnProgramLaunch: false }
        : !selected.length ? { programMonitoring: true } : {}),
    } });
    setAdding(false);
    setManual(''); setError('');
  };
  const optionsFor = (current: string) => [{ value: '', label: !selected.length ? tr("프로그램 제한 없음") : current ? tr("이 프로그램 해제") : tr("추가할 프로그램 선택") },
    ...(current && !programs.some(p => sameProgram(p.executable, current))
      ? [{ value: current, label: tr("{0} · 저장된 프로그램", current) }] : []),
    ...programs.filter(p => sameProgram(current, p.executable) || !includesProgram(selected, p.executable))
      .map(p => ({ value: sameProgram(current, p.executable) ? current : p.executable, label: `${p.executable} · ${p.title}` })),
  ];
  return <section className="project-program-settings settings-stack" aria-labelledby={`${id}-heading`}>
    <div className="settings-section-head">
      <h3 id={`${id}-heading`}>{tr("활성 프로그램에서만 측정")}</h3>
      <p className="muted">{tr("감시를 켜면 등록한 프로그램의 창이 맨 앞에 있을 때만 시간을 재요. 다른 창에서는 기다리고, 뽀모도로 휴식은 계속 흘러요.")}</p>
    </div>
    <div className="field-row">
      <span className="lbl" id={`${id}-monitor`}>{tr("프로그램 감시")}</span>
      <span className="idle-toggle-control"><span aria-hidden="true">{monitoring ? 'ON' : 'OFF'}</span>
        <button type="button" className="toggle" role="switch" aria-checked={monitoring} aria-labelledby={`${id}-monitor`}
          disabled={!supportsProgramTracking && !monitoring} onClick={() => dispatch({ type: 'updateProject', id: project.id,
            now: Date.now(), patch: { programMonitoring: !monitoring } })}><span /></button>
      </span>
    </div>
    <div className="field-row">
      <span className="lbl" id={`${id}-auto-start`}>{tr("프로그램 실행 시 자동 시작")}</span>
      <span className="idle-toggle-control"><span aria-hidden="true">{autoStart ? 'ON' : 'OFF'}</span>
        <button type="button" className="toggle" role="switch" aria-checked={autoStart} aria-labelledby={`${id}-auto-start`}
          aria-describedby={`${id}-auto-help`} disabled={!monitoring || (!supportsProgramTracking && !autoStart)}
          onClick={() => dispatch({ type: 'updateProject', id: project.id, now: Date.now(),
            patch: { autoStartOnProgramLaunch: !autoStart } })}><span /></button>
      </span>
    </div>
    <p className="muted" id={`${id}-auto-help`}>{tr("몰입로그가 켜져 있으면 등록한 프로그램을 열 때 이 프로젝트의 타이머가 시작돼요. 직접 멈춘 뒤에는 프로그램을 다시 열 때까지 기다려요.")}</p>
    <div className="field">
      <label htmlFor={id}>{tr("측정할 프로그램")}</label>
      <div className="program-selections" ref={listRef}>
        {rows.map((program, index) => <div className="program-selection-row" key={index}>
          <Select id={index === 0 ? id : `${id}-${index}`} label={index > 0 ? tr("측정할 프로그램 {0}", index + 1) : undefined}
            value={program} options={optionsFor(program)} onChange={value => {
              if (value && selected.some((item, i) => i !== index && sameProgram(item, value))) {
                setError(tr("이미 등록된 프로그램이에요.")); return;
              }
              const next = [...selected];
              if (value) next[index] = value;
              else next.splice(index, 1);
              apply(next); focusRow(index);
            }} />
          {(program || adding) && <button type="button" className="icon-btn program-remove"
            aria-label={program ? tr("{0} 제거", program) : tr("프로그램 추가 취소")} title={program ? tr("프로그램 제거") : tr("추가 취소")}
            onClick={() => {
              if (program) { apply(selected.filter((_, i) => i !== index)); focusRow(index); }
              else { setAdding(false); requestAnimationFrame(() => addRef.current?.focus()); }
            }}><Icon name="close" size={16} /></button>}
        </div>)}
      </div>
      {supportsProgramTracking && <div className="program-list-actions">
        {selected.length > 0 && <button ref={addRef} className="btn small" type="button" disabled={adding} onClick={() => {
          setAdding(true);
          focusRow(selected.length); setError('');
        }}><Icon name="plus" size={14} />{tr("프로그램 추가")}</button>}
        <button className="btn small" type="button" disabled={busy} onClick={() => void refresh()}>{busy ? tr("불러오는 중…") : tr("실행 중인 프로그램 새로고침")}</button>
      </div>}
    </div>
    {supportsProgramTracking ? <>
      <form className="program-manual field" onSubmit={event => {
        event.preventDefault();
        const value = manual.trim();
        if (!validProgram(value)) { setError(tr("Code.exe처럼 실행 파일 이름을 입력해 주세요.")); return; }
        if (includesProgram(selected, value)) { setError(tr("이미 등록된 프로그램이에요.")); return; }
        apply([...selected, value]);
      }}>
        <label htmlFor={`${id}-manual`}>{tr("실행 파일 이름 직접 입력")}</label>
        <div className="program-manual-row"><input className="text-input" id={`${id}-manual`} value={manual} onChange={e => setManual(e.target.value)} placeholder={tr("예: Code.exe")} maxLength={260} spellCheck={false} /><button className="btn" disabled={!manual.trim()} type="submit">{tr("추가")}</button></div>
      </form>
      <p className="muted">{tr("프로그램 변경은 즉시 저장돼요. 같은 프로그램의 모든 창에 적용되며, 목록에 없으면 프로그램을 실행한 뒤 새로고침해 주세요.")}</p>
    </> : <p className="muted">{tr("프로그램 감시와 자동 시작은 Windows 앱에서 쓸 수 있어요. 여기서 시간을 재려면 프로그램 감시를 꺼 주세요.")}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
