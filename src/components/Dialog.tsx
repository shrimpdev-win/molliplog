import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { confirmDialog } from '../lib/confirm';
import { focusDialogOpener } from '../lib/dialogFocus';
import { MIN, toDateInput, toTimeInput } from '../lib/time';
import { clamp, uid } from '../lib/util';
import { useStore } from '../state/store';
import type { Session } from '../state/types';
import { DateField, TimeField } from './DateField';
import { NumberField } from './NumberField';
import { Select } from './Select';
import { Dialog } from './DialogFrame';
export { Dialog } from './DialogFrame';

export function SessionDialog({ session, initialStart, initialDuration, onClose }: {
  session?: Session; initialStart?: number; initialDuration?: number; onClose: () => void;
}) {
  useLocale();
  const { state, dispatch, toast, savedToast } = useStore();
  const ids = { name: useId(), project: useId(), date: useId(), time: useId(), minutes: useId(), note: useId(), tags: useId() };
  const initialName = session?.name ?? '';
  const initialProjectId = session?.projectId ?? state.projects[0].id;
  const initialNote = session?.note ?? '';
  const initialTags = session?.tags?.map((tag) => `#${tag}`).join(' ') ?? '';
  const [name, setName] = useState(initialName);
  const [projectId, setProjectId] = useState(initialProjectId);
  const [note, setNote] = useState(initialNote);
  const [tags, setTags] = useState(initialTags);
  const [defaultStart] = useState(() => session?.start ?? initialStart ?? Date.now() - 60 * MIN);
  const initialDate = toDateInput(defaultStart);
  const initialTime = toTimeInput(defaultStart);
  const [date, setDate] = useState(initialDate);
  const [time, setTime] = useState(initialTime);
  const originalMinutes = String(Number(((session?.duration ?? initialDuration ?? 60 * MIN) / MIN).toFixed(2)));
  const [minutes, setMinutes] = useState(originalMinutes);
  const maxMinutes = Math.max(1440, Math.ceil((session?.duration ?? 0) / MIN));
  const [invalidFields, setInvalidFields] = useState<{ date?: boolean; time?: boolean; minutes?: boolean }>({});
  const invalid = Boolean(invalidFields.date || invalidFields.time || invalidFields.minutes);
  const draft = JSON.stringify([name, projectId, date, time, minutes, note, tags]);
  const [originalDraft] = useState(draft);
  const dirty = draft !== originalDraft;
  const closing = useRef(false);

  useEffect(() => {
    const syncInvalid = (elementId: string, isInvalid?: boolean) => {
      const el = document.getElementById(elementId);
      if (!el) return;
      if (isInvalid) el.setAttribute('aria-invalid', 'true');
      else el.removeAttribute('aria-invalid');
    };
    syncInvalid(ids.date, invalidFields.date);
    syncInvalid(ids.time, invalidFields.time);
  }, [ids.date, ids.time, invalidFields.date, invalidFields.time]);

  const close = async () => {
    if (closing.current) return;
    closing.current = true;
    try {
      if (dirty && !await confirmDialog({
        title: tr("변경 내용을 저장하지 않고 닫을까요?"),
        confirmLabel: tr("저장하지 않고 닫기"),
      })) return;
      onClose();
    } finally {
      closing.current = false;
    }
  };

  const parsedMinutes = Number(minutes);
  const minutesMin = minutes.trim() === '' || (Number.isFinite(parsedMinutes) && parsedMinutes >= 1) ? 1 : 1 / 60;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    if (submitter instanceof HTMLElement) focusDialogOpener({ currentTarget: submitter });
    const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(new Date(`${date}T00:00`).getTime());
    const timeValid = /^\d{2}:\d{2}/.test(time) && Number.isFinite(new Date(`2000-01-01T${time}`).getTime());
    const start = new Date(`${date}T${time}`).getTime();
    const mins = Number(minutes);
    const minutesValid = minutes.trim() !== '' && Number.isFinite(mins) && mins > 0;
    if (!dateValid || !timeValid || !Number.isFinite(start) || !minutesValid) {
      setInvalidFields({
        date: !dateValid || (!Number.isFinite(start) && timeValid),
        time: !timeValid || (!Number.isFinite(start) && dateValid),
        minutes: !minutesValid,
      });
      toast(tr("날짜·시간·길이를 확인해 주세요"));
      return;
    }
    const length = Math.round(clamp(mins, 1 / 60, maxMinutes) * MIN);
    const metadata = { name: name.trim() || tr("직접 입력한 작업"), projectId, note: note.trim(),
      tags: [...new Set(tags.split(/[\s,#]+/u).filter(Boolean).map((tag) => tag.slice(0, 30)))].slice(0, 20) };
    if (session) {
      if (!dirty) {
        onClose();
        return;
      }
      const rebuild = minutes !== originalMinutes && length !== session.duration;
      if (rebuild && !await confirmDialog({ title: tr("작업 길이를 다시 작성할까요?"), message: tr("실제 작업 구간을 하나로 합치고 랩과 집중 완료 표시를 초기화해요."), confirmLabel: tr("길이 변경"), tone: 'danger' })) return;
      const patch = {
        ...(projectId !== session.projectId ? { projectId } : {}),
        ...(name !== session.name ? { name: metadata.name } : {}),
        ...(note !== (session.note ?? '') ? { note: metadata.note } : {}),
        ...(tags !== (session.tags?.map((tag) => `#${tag}`).join(' ') ?? '') ? { tags: metadata.tags } : {}),
        ...(date !== initialDate || time !== initialTime ? { start } : {}),
        ...(minutes !== originalMinutes ? { duration: length } : {}),
      };
      if (Object.keys(patch).length === 0) {
        onClose();
        return;
      }
      if (!dispatch({ type: 'updateSession', id: session.id, rebuild, patch })) {
        toast(tr("저장 실패"));
        return;
      }
    } else {
      if (!dispatch({
        type: 'addSession',
        session: { id: uid(), ...metadata, kind: 'manual', start, end: start + length, duration: length, segments: [{ start, end: start + length }] },
      })) {
        toast(tr("저장 실패"));
        return;
      }
    }
    void savedToast(session ? tr("기록을 수정했어요") : tr("기록을 추가했어요"));
    onClose();
  };

  return (
    <Dialog title={session ? tr("기록 편집") : tr("기록 직접 추가")} onClose={() => void close()}>
      <form className="dialog-form" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor={ids.name}>{tr("한 일")}</label>
          <input id={ids.name} className="text-input" value={name} maxLength={60} autoComplete="off" placeholder={tr("예: 고객사 통화")} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.project}>{tr("프로젝트")}</label>
          <Select id={ids.project} value={projectId} onChange={setProjectId}
            options={state.projects.map((p) => ({ value: p.id, label: p.name, color: p.color }))} />
        </div>
        <div className="field-pair three">
          <div className="field">
            <label htmlFor={ids.date}>{tr("날짜")}</label>
            <DateField id={ids.date} value={date} onChange={(value) => { setDate(value); setInvalidFields((prev) => ({ ...prev, date: false })); }} required />
          </div>
          <div className="field">
            <label htmlFor={ids.time}>{tr("시작")}</label>
            <TimeField id={ids.time} value={time} onChange={(value) => { setTime(value); setInvalidFields((prev) => ({ ...prev, time: false })); }} required />
          </div>
          <div className="field">
            <label htmlFor={ids.minutes}>{tr("길이(분)")}</label>
            <NumberField
              id={ids.minutes}
              label={tr("길이(분)")}
              inputMode="decimal"
              min={minutesMin}
              max={maxMinutes}
              step={5}
              inputStep="any"
              aria-invalid={invalidFields.minutes || undefined}
              value={minutes}
              onChange={(value) => { setMinutes(value); setInvalidFields((prev) => ({ ...prev, minutes: false })); }}
              required
            />
          </div>
        </div>
        {invalid && <span className="field-error" role="alert">{tr("날짜 · 시작 시간 · 길이를 다시 확인해 주세요")}</span>}
        <div className="field">
          <label htmlFor={ids.note}>{tr("회고 메모")}</label>
          <input id={ids.note} className="text-input" value={note} maxLength={500} autoComplete="off" placeholder={tr("진행 내용이나 다음에 할 일을 적어 두세요")} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.tags}>{tr("태그")}</label>
          <input id={ids.tags} className="text-input" value={tags} maxLength={640} autoComplete="off" placeholder={tr("#기획 #고객사 · 띄어쓰기로 구분")} onChange={(e) => setTags(e.target.value)} />
        </div>
        <div className="dialog-foot">
          <span className="spacer" />
          <button type="button" className="btn" onClick={() => void close()}>
            {tr("취소")}</button>
          <button type="submit" className="btn accent">
            {session ? tr("저장") : tr("추가")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
