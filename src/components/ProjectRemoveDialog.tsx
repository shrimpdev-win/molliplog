import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useId, useState } from 'react';
import { confirmDialog } from '../lib/confirm';
import { focusDialogOpener } from '../lib/dialogFocus';
import { useStore } from '../state/store';
import type { Project } from '../state/types';
import { Dialog } from './DialogFrame';
import { Select } from './Select';

/** 프로젝트를 지울 때 기록을 다른 프로젝트로 옮길지, 함께 지울지 고른다. */
export function ProjectRemoveDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  useLocale();
  const { state, dispatch, savedToast } = useStore();
  const ids = { mode: useId(), target: useId() };
  const others = state.projects.filter((p) => p.id !== project.id);
  const [mode, setMode] = useState<'move' | 'delete'>('move');
  const [target, setTarget] = useState(others[0]?.id ?? '');
  const owned = (x: { projectId: string }) => x.projectId === project.id;
  const sessionCount = state.sessions.filter(owned).length;
  const projectTimers = state.timers.filter(owned);
  const timerCount = projectTimers.length;
  const hasActiveWork = projectTimers.some((t) => t.running || t.elapsed > 0 || t.sessionStart !== null);
  const taskCount = state.tasks?.filter(owned).length ?? 0;
  const routineCount = state.routines?.filter(owned).length ?? 0;
  const hasRecords = sessionCount > 0 || hasActiveWork || taskCount > 0 || routineCount > 0;
  const counts = [
    [tr("기록"), sessionCount],
    [tr("타이머"), timerCount],
    [tr("할 일"), taskCount],
    [tr("루틴"), routineCount],
  ] as const;
  const summary = hasRecords ? counts.filter(([, n]) => n > 0).map(([label, n]) => tr("{0} {1}개", label, n)).join(' · ') : '';
  const targetName = others.find((p) => p.id === target)?.name ?? '';
  const submit = async () => {
    const deleteData = !hasRecords || mode === 'delete';
    if (hasRecords && mode === 'delete' && summary && !(await confirmDialog({
      title: tr("정말 함께 지울까요?"), message: tr("{0}가 사라지고 되돌릴 수 없어요.", summary), confirmLabel: tr("모두 지우기"), tone: 'danger',
    }))) return;
    if (!dispatch({ type: 'removeProject', id: project.id, moveTo: target, deleteData })) return;
    void savedToast(deleteData ? tr("'{0}' 프로젝트를 지웠어요", project.name) : tr("'{0}'의 내용을 '{1}'(으)로 옮겼어요", project.name, targetName));
    onClose();
  };
  return (
    <Dialog title={tr("'{0}' 프로젝트 지우기", project.name)} onClose={onClose}>
      <div className="dialog-form">
        <p className="muted">{summary ? tr("이 프로젝트에 {0}가 있어요.", summary) : tr("이 프로젝트에 딸린 기록이 없어요.")}</p>
        {summary && <>
          <div className="field" role="radiogroup" aria-labelledby={ids.mode}>
            <span id={ids.mode}>{tr("딸린 내용은")}</span>
            <label className="check-row"><input type="radio" name={ids.mode} checked={mode === 'move'} onChange={() => setMode('move')} />{tr("다른 프로젝트로 옮기기")}</label>
            <label className="check-row"><input type="radio" name={ids.mode} checked={mode === 'delete'} onChange={() => setMode('delete')} />{tr("함께 지우기")}</label>
          </div>
          {mode === 'move' && <div className="field">
            <label htmlFor={ids.target}>{tr("옮길 프로젝트")}</label>
            <Select id={ids.target} value={target} onChange={setTarget}
              options={others.map((p) => ({ value: p.id, label: p.name, color: p.color }))} />
          </div>}
          {mode === 'delete' && <p className="muted">{tr("진행 중인 타이머 시간도 저장하지 않고 지워요.")}</p>}
        </>}
        <div className="dialog-foot">
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>{tr("취소")}</button>
          <button type="button" className="btn danger" onClickCapture={focusDialogOpener} onClick={() => void submit()}>{tr("지우기")}</button>
        </div>
      </div>
    </Dialog>
  );
}
