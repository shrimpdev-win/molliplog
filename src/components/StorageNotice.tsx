import { getIntlLocale, tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useId } from 'react';
import { confirmDialog } from '../lib/confirm';
import { focusDialogOpener } from '../lib/dialogFocus';
import { downloadText } from '../lib/util';
import { toData } from '../state/reducer';
import { useStore } from '../state/store';
import { Character } from './Character';
import { useJsonBackup } from './useJsonBackup';
import './StorageNotice.css';

export function SaveStatus() {
  useLocale();
  const { storageError, saveStatus, lastSavedAt } = useStore();
  if (storageError) return null;
  return <div className="save-status" role="status" aria-live="polite">
    {{ pending: tr("저장 대기"), saving: tr("저장 중…"), saved: tr("기기에 저장됨"), failed: tr("저장 실패"), conflict: tr("다른 창과 저장 충돌") }[saveStatus]}
    {lastSavedAt !== null && <span> {tr(" · 마지막 저장 {0}", new Date(lastSavedAt).toLocaleTimeString(getIntlLocale()))}</span>}
  </div>;
}

export function StorageNotice() {
  useLocale();
  const { state, storageError, storageBlocked, recoveryRaw, retrySave, loadLatest, toast } = useStore();
  const backup = useJsonBackup();
  const titleId = useId();
  if (!storageError) return null;
  // 상위 알림 영역(role=status)과 겹쳐 두 번 읽히지 않도록, 긴급 안내(제목·사유)만 alert로 두고 버튼 묶음은 이름 있는 영역으로 둔다
  return (
    <div className="storage-notice" role="region" aria-labelledby={titleId}>
      <Character mood="paused" size={52} className="storage-molly" />
      <div className="storage-body">
        <div role="alert">
          <strong id={titleId}>{tr("저장 확인이 필요해요")}</strong>
          <p>{storageError}</p>
        </div>
        <p className="muted">{tr("1단계: 먼저 지금 기록을 파일로 백업해 두세요.")}</p>
        <div className="btn-row">
          <button className="btn small accent" disabled={backup.busy} onClick={() => void backup.send('molliplog-unsaved-backup.json', toData(state))}>
            {tr("현재 데이터 백업")}</button>
          {backup.busy && <button className="btn small" onClick={backup.cancel}>{tr("백업 만들기 취소")}</button>}
          {recoveryRaw !== null && storageBlocked && (
            <button className="btn small" onClick={() => downloadText('molliplog-recovery.txt', recoveryRaw, 'text/plain')}>{tr("손상 원본 내보내기")}</button>
          )}
          {storageBlocked && <button className="btn small" onClickCapture={focusDialogOpener} onClick={async () => {
            if (!(await confirmDialog({ title: tr("최신 저장본을 불러올까요?"), message: tr("지금 화면에서 저장하지 못한 변경은 사라져요."), confirmLabel: tr("불러오기"), tone: 'danger' }))) return;
            if (await loadLatest()) toast(tr("최신 저장본을 불러왔어요"));
          }}>{tr("최신 저장본 불러오기")}</button>}
          <button className={storageBlocked ? 'btn small danger' : 'btn small'} onClickCapture={focusDialogOpener} onClick={async () => {
            if (storageBlocked && !(await confirmDialog({ title: tr("지금 화면의 데이터로 저장할까요?"), message: tr("저장소에 있던 기존 데이터가 바뀌어요. 원본을 먼저 내보내 두세요."), confirmLabel: tr("저장 재개"), tone: 'danger' }))) return;
            if (await retrySave()) toast(tr("변경 사항을 저장했어요"));
          }}>
            {storageBlocked ? tr("현재 데이터로 저장 재개") : tr("저장 다시 시도")}
          </button>
        </div>
        {backup.busy && <p role="status">{tr("현재 데이터 백업을 만들고 있어요…")}</p>}
        {backup.error && <p role="alert">{backup.error}</p>}
      </div>
    </div>
  );
}
