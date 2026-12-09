import { getIntlLocale, tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { confirmDialog } from '../lib/confirm';
import { focusDialogOpener } from '../lib/dialogFocus';
import { connectGoogle, disconnectGoogle, googleSupport, prepareGoogle, restoreGoogle, withGoogle, type GoogleAccount } from '../lib/google';
import { GoogleAuthExpired, compactRemote, compactTargets, readRemote, writeRemote, selectRemoteSources, RemoteCache, REMOTE_LIMITS, type RemoteBackup, type SyncProgress } from '../lib/sync';
import { mergeMany, type MergeChoices, type MergeResult } from '../lib/merge';
import { digestInput, runDataJob } from '../lib/dataJobs';
import { createMergeProcessor } from '../lib/mergeProcessor';
import type { Data } from '../state/types';
import { toData } from '../state/reducer';
import { useStore } from '../state/store';
import { SyncConflicts } from './SyncConflicts';
import { RemoteRecovery } from './RemoteRecovery';

// Clear retired legacy sync config key from older versions.
try { localStorage.removeItem('molliplog:sync-config'); } catch { /* 저장소를 못 써도 동기화와 무관하다 */ }
const remoteCache = new RemoteCache();
const syncDigest = (data: Data, signal?: AbortSignal) => runDataJob({ kind: 'digest', data: digestInput(data) }, signal);

function formatSyncError(error: unknown): string {
  if (!(error instanceof Error)) return tr("구글 드라이브에 연결하지 못했어요. 네트워크를 확인해 주세요.");
  if (error.name === 'TimeoutError' || /timed?\s*out/i.test(error.message)) {
    return tr("응답 시간이 지났어요. 네트워크 상태를 확인하고 다시 시도해 주세요.");
  }
  if (/failed to fetch|load failed|networkerror|err_internet_disconnected|dns|tcp connect/i.test(error.message)) {
    return tr("구글 드라이브에 연결하지 못했어요. 네트워크를 확인해 주세요.");
  }
  return error.message;
}

export function DataManagement() {
  useLocale();
  const { state, replaceData, toast, storageBlocked } = useStore();
  const [support] = useState(googleSupport);
  const [account, setAccount] = useState<GoogleAccount | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [report, setRemote] = useState<RemoteBackup | null>(null);
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const remote = useMemo(() => report?.issues?.length ? selectedSourceIds.length ? selectRemoteSources(report, selectedSourceIds) : null : report, [report, selectedSourceIds]);
  const compactable = useMemo(() => remote ? compactTargets(remote) : [], [remote]);
  const [choices, setChoices] = useState<MergeChoices>({});
  const [digestStatus, setDigestStatus] = useState<
    { kind: 'checking' } | { kind: 'unavailable' } | { kind: 'ready'; value: string }
  >({ kind: 'checking' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [cancellable, setCancellable] = useState(false);
  const operation = useRef<AbortController | null>(null), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; operation.current?.abort(); }; }, []);
  const localData = useMemo(() => toData(state), [state.timers, state.activeId, state.sessions, state.projects, state.settings, state.tasks, state.routines, state.history, state.versions, state.syncState]);
  const sources = useMemo(() => remote?.sources ?? (remote?.data ? [{ id: 'remote', data: remote.data }] : null), [remote]);
  const processor = useRef<ReturnType<typeof createMergeProcessor> | null>(null);
  const [previewState, setPreviewState] = useState<{ local: Data; remote: RemoteBackup; choices: MergeChoices; result: MergeResult } | null>(null);
  useEffect(() => {
    setPreviewState(null);
    if (!sources) return;
    const current = createMergeProcessor(localData, sources); processor.current = current;
    return () => { current.dispose(); if (processor.current === current) processor.current = null; };
  }, [localData, sources]);
  useEffect(() => {
    if (!remote || !sources || !processor.current) return;
    let active = true;
    void processor.current.calculate(choices).then(result => {
      if (active) setPreviewState({ local: localData, remote, choices, result });
    }).catch(error => { if (active && error?.name !== 'AbortError') setMessage(error instanceof Error ? error.message : tr("병합 자료를 처리하지 못했어요.")); });
    return () => { active = false; };
  }, [localData, sources, remote, choices]);
  const preview = previewState?.local === localData && previewState.remote === remote && previewState.choices === choices ? previewState.result : null;
  const previewPending = !!remote?.data && !preview;
  useEffect(() => {
    if (!state.syncState) return;
    let active = true;
    const controller = new AbortController();
    setDigestStatus({ kind: 'checking' });
    void syncDigest(toData(state), controller.signal)
      .then(value => { if (active) setDigestStatus({ kind: 'ready', value }); })
      .catch(() => { if (active) setDigestStatus({ kind: 'unavailable' }); });
    return () => { active = false; controller.abort(); };
  }, [state.sessions, state.projects, state.tasks, state.routines, state.versions, state.syncState]);
  useEffect(() => {
    let active = true;
    void prepareGoogle().catch(() => undefined);
    void restoreGoogle().then((saved) => { if (active) setAccount(saved); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  const run = async (work: (signal: AbortSignal) => Promise<void>, allowCancel = false) => {
    if (operation.current) return;
    const controller = new AbortController(); operation.current = controller;
    setBusy(true); setMessage(''); setProgress(null); setCancellable(allowCancel);
    try { await work(controller.signal); }
    catch (error) {
      if (!mounted.current) return;
      if (error instanceof GoogleAuthExpired) { remoteCache.clear(); setAccount(null); setRemote(null); }
      setMessage(controller.signal.aborted ? tr("작업을 취소했어요. 업로드를 시작했다면 새 원본이 드라이브에 남을 수 있어요. 다시 상태를 확인해 주세요. 이 기기의 기록은 바꾸지 않았어요.") : formatSyncError(error));
    }
    finally { operation.current = null; if (mounted.current) { setBusy(false); setCancellable(false); setProgress(null); } }
  };
  const connect = () => {
    if (support !== 'desktop' && support !== 'web') return;
    void run(async signal => {
      setConnecting(true);
      try { remoteCache.clear(); setAccount(await connectGoogle(undefined, signal)); setRemote(null); setMessage(tr("구글 드라이브에 연결했어요.")); }
      catch (error) {
        if (!signal.aborted) throw error;
        if (mounted.current) setMessage(tr("구글 연결을 취소했어요."));
      }
      finally { if (mounted.current) setConnecting(false); }
    });
  };
  const disconnect = async () => {
    if (!(await confirmDialog({ title: tr("구글 드라이브 연결을 끊을까요?"), message: tr("드라이브에 올린 백업은 그대로 남아요. 이 기기의 기록도 그대로예요."), confirmLabel: tr("연결 끊기") }))) return;
    void run(async () => {
      const result = await disconnectGoogle();
      remoteCache.clear(); setAccount(null); setRemote(null);
      setMessage(result.revoked ? tr("연결을 끊었어요.") : tr("이 기기 연결은 끊었지만 구글 계정의 권한 철회를 확인하지 못했어요. 네트워크 연결 후 구글 계정 설정에서 확인해 주세요."));
    });
  };
  const changeStatus = digestStatus.kind === 'checking' ? tr("변경 상태 확인 중")
    : digestStatus.kind === 'unavailable' ? tr("변경 상태를 확인하지 못했어요")
      : digestStatus.value === state.syncState?.digest ? tr("확인된 변경까지 전송됨") : tr("전송할 변경 있음");
  return <>
    <div className="panel" id="drive-sync">
      <h2>{tr("구글 드라이브 동기화")}</h2>
      <p className="sync-status" role="status">{state.syncState ? tr("마지막 업로드 확인 {0} · {1}", new Date(state.syncState.at).toLocaleString(getIntlLocale()), changeStatus) : tr("아직 동기화한 기록이 없어요")}</p>
      <p className="muted">{tr("내 구글 드라이브에 프로젝트와 기록을 올리고 다른 기기의 기록과 합칩니다. 이 기기의 설정과 실행 중인 타이머는 유지됩니다.")}</p>
      <div className="field-col sync-fields">
        {(support === 'mobile' || support === 'unconfigured') && <div>
          <p className="muted">{tr("{0} 지금은 백업 파일을 내보내 다른 기기에서 불러올 수 있어요.", support === 'mobile' ? tr("휴대폰 앱의 구글 드라이브 연결은 아직 지원하지 않아요.") : tr("이 빌드에는 구글 연결 설정이 없어 로그인을 사용할 수 없어요."))}</p>
          <button className="btn" onClick={() => { const panel = document.getElementById('backup-transfer'); panel?.scrollIntoView({ block: 'start' }); panel?.focus({ preventScroll: true }); }}>{tr("백업 내보내기·불러오기 찾기")}</button>
        </div>}
        {(support === 'desktop' || support === 'web') && (account ? <>
          <div className="google-account">
            <span className="google-badge" aria-hidden="true">G</span>
            <span className="google-account-text"><strong>{account.email || tr("구글 계정")}</strong><span className="muted">{tr("드라이브의 앱 전용 공간에만 접근해요")}</span></span>
            <button className="btn small" disabled={busy} onClickCapture={focusDialogOpener} onClick={() => void disconnect()}>{tr("연결 끊기")}</button>
          </div>
          <button className="btn" disabled={busy} onClick={() => void run(async signal => {
            setRemote(null); setSelectedSourceIds([]); setChoices({});
            const result = await withGoogle((token, fetcher, endpoints) => readRemote(token, fetcher, endpoints, remoteCache, { signal, onProgress: setProgress, inspect: true }), undefined, signal);
            signal.throwIfAborted(); setRemote(result);
            setMessage(result.issues?.length ? tr("읽지 못한 백업 {0}개가 있어요. 아래 원본과 복구할 정상 백업을 확인해 주세요.", result.issues.length) : result.exists ? tr("드라이브 기록 {0}개를 확인했어요.", result.data!.sessions.length) : tr("드라이브에 아직 백업이 없어요. 동기화하면 새로 만들어요."));
          }, true)}>{tr("드라이브 상태 확인")}</button>
          {report?.exists && <p className="muted">
            {tr("드라이브 백업 {0}개 · 사용량 {1} / {2} MB", report.fileCount ?? report.files?.length ?? 0, ((report.totalBytes ?? 0) / 1024 / 1024).toFixed(1), Math.round(REMOTE_LIMITS.totalBytes / 1024 / 1024))}
          </p>}
          {!!report?.issues?.length && <RemoteRecovery key={report.revision} report={report} selected={selectedSourceIds} busy={busy} onSelect={ids => { setSelectedSourceIds(ids); setChoices({}); }} />}
          {remote && <>
            {previewPending && <p role="status">{tr("병합할 기록을 확인하고 있어요…")}</p>}
            {preview && <p>{tr("현재 {0}개 · 합친 기록 {1}개 · 서로 다른 항목 {2}개", state.sessions.length, preview.data.sessions.length, preview.conflicts)}</p>}
            {preview && <SyncConflicts conflicts={preview.details} choices={choices} local={localData} sources={sources ?? []} onChange={(key, value) => setChoices((current) => ({ ...current, [key]: value }))} />}
            {!!preview?.dependencies.length && <p className="muted">{tr("선택한 기록에 연결된 백업 항목 {0}개를 유지합니다.", preview.dependencies.length)}</p>}
            <p className="muted">{tr("삭제 이력도 함께 반영해요. 동시에 수정·삭제한 항목은 내용을 보고 하나씩 선택해 주세요. 선택하지 않은 원격 버전은 기존 업로드 파일에 남아요.")}</p>
            {storageBlocked && <p role="alert">{tr("저장 충돌을 먼저 해결한 뒤 동기화해 주세요.")}</p>}
            <div className="btn-row">
            <button className="btn accent" disabled={busy || previewPending || !!preview?.unresolved || storageBlocked} onClickCapture={focusDialogOpener} onClick={async () => {
              if (!(await confirmDialog({ title: tr("기록을 합쳐 동기화할까요?"), message: remote.issues?.length ? tr("읽지 못한 원본 {0}개를 남겨 두고 선택한 정상 백업 {1}개만 합쳐 저장해요. 선택하지 않은 파일의 수정·삭제는 반영되지 않을 수 있어요.", remote.issues.length, remote.sources!.length) : tr("표시된 기록을 합쳐 구글 드라이브와 이 기기에 저장해요."), confirmLabel: tr("동기화") }))) return;
              void run(async signal => {
                const merged = preview?.data ?? toData(state);
                await withGoogle((token, fetcher, endpoints) => writeRemote(token, remote, merged, fetcher, endpoints, { signal, onProgress: setProgress }), undefined, signal);
                const digest = await syncDigest(merged, signal);
                let needsReview = false;
                const refreshed = await withGoogle((token, fetcher, endpoints) => readRemote(token, fetcher, endpoints, remoteCache, { signal, onProgress: setProgress, inspect: true }), undefined, signal);
                signal.throwIfAborted(); setCancellable(false); setProgress({ phase: 'saving', completed: 0, downloadedBytes: 0, cachedBytes: 0 });
                let committedData: Data | null = null;
                const committed = await replaceData((current) => {
                  // Preserve edits made locally during the request, including deletions.
                  const joined = mergeMany(current, [{ id: 'uploaded', data: merged }], 'local').data;
                  if (remote.issues?.length || refreshed.issues?.length) { needsReview = true; committedData = joined; return { ...joined, syncState: { at: Date.now(), digest } }; }
                  const latest = mergeMany(joined, refreshed.sources ?? [], {});
                  needsReview = latest.unresolved > 0;
                  committedData = needsReview ? joined : latest.data;
                  return { ...committedData, syncState: { at: Date.now(), digest } };
                });
                setRemote(needsReview ? refreshed : null); setChoices({}); setSelectedSourceIds([]);
                if (committed) { toast(needsReview ? tr("업로드를 보존했어요. 원격 상태를 다시 확인해 주세요.") : tr("기록을 동기화했어요")); setMessage(needsReview ? remote.issues?.length ? tr("선택한 정상 백업을 합쳐 저장했어요. 읽지 못했거나 선택하지 않은 원본은 그대로 남겨 두었어요.") : tr("전송 중 추가된 원격 변경이나 읽지 못한 파일이 있어요. 아래 내용을 확인한 뒤 다시 동기화해 주세요.") : tr("업로드한 파일을 다시 읽어 확인했어요. 전송 중 생긴 변경은 다음 동기화에 포함돼요.")); }
                else setMessage(tr("드라이브에는 저장했지만 이 기기에 저장하지 못했어요. 저장 안내에서 다시 시도해 주세요."));
              }, true);
            }}>{tr("기록 합쳐 동기화")}</button>
            {compactable.length > 1 && <button className="btn" disabled={busy || previewPending || !!preview?.unresolved || storageBlocked} onClickCapture={focusDialogOpener} onClick={async () => {
              if (!(await confirmDialog({
                title: tr("오래된 드라이브 백업을 정리할까요?"),
                message: tr("현재 합친 기록을 새 백업 1개로 안전하게 올려 검증한 뒤, 이전 드라이브 파일 {0}개를 삭제해 용량을 비워요.", compactable.length),
                confirmLabel: tr("정리하기"),
                tone: 'danger',
              }))) return;
              void run(async signal => {
                const merged = preview?.data ?? toData(state);
                let keptId: string | undefined;
                const result = await withGoogle(
                  (token, fetcher, endpoints) => compactRemote(token, remote, merged, fetcher, endpoints, {
                    signal,
                    onProgress: setProgress,
                    keptId,
                    onUploaded: (id) => { keptId = id; },
                  }),
                  undefined,
                  signal,
                );
                const digest = await syncDigest(merged, signal);
                remoteCache.clear();
                signal.throwIfAborted(); setCancellable(false); setProgress({ phase: 'saving', completed: 0, downloadedBytes: 0, cachedBytes: 0 });
                const committed = await replaceData((current) => ({ ...mergeMany(current, [{ id: 'uploaded', data: merged }], 'local').data, syncState: { at: Date.now(), digest } }));
                setRemote(null); setChoices({}); setSelectedSourceIds([]);
                if (committed) {
                  toast(tr("드라이브 백업을 정리했어요"));
                  setMessage(result.failed > 0
                    ? tr("새 백업을 확인하고 이전 파일 {0}개를 정리했어요. {1}개는 삭제하지 못해 남아 있어요.", result.deleted, result.failed)
                    : tr("새 백업을 확인하고 이전 파일 {0}개를 정리했어요.", result.deleted));
                } else setMessage(tr("드라이브는 정리했지만 이 기기에 저장하지 못했어요. 저장 안내에서 다시 시도해 주세요."));
              }, true);
            }}>{tr("오래된 백업 정리")}</button>}
            </div>
          </>}
        </> : <>
          <button className="btn accent google-connect" disabled={busy} onClick={connect}>
            <span className="google-badge" aria-hidden="true">G</span>{tr("구글로 로그인")}</button>
          {connecting && (support === 'desktop' || support === 'web') && <p className="muted">{support === 'desktop' ? tr("열린 브라우저에서 구글 계정을 고르고 허용해 주세요. ") : tr("열린 팝업에서 구글 계정을 고르고 허용해 주세요. ")}<button type="button" className="link-btn" onClick={() => operation.current?.abort()}>{tr("그만 기다리기")}</button></p>}
          <p className="muted">{tr("몰입로그 전용 숨은 폴더에 업로드별 백업을 남겨요. 기존 파일을 덮어쓰거나 자동 삭제하지 않아요.")}</p>
        </>)}
        {progress && <div className="sync-operation" role="status">
          {progress.phase === 'listing' ? tr("드라이브 목록 확인 중 · 원본 {0}개 찾음", progress.completed) : progress.phase === 'reading' ? tr("백업 검사 {0} / {1}개 · 받은 본문 {2} MB · 캐시 {3} MB", progress.completed, progress.total, (progress.downloadedBytes / 1024 / 1024).toFixed(1), (progress.cachedBytes / 1024 / 1024).toFixed(1)) : progress.phase === 'merging' ? tr("검사를 통과한 백업을 비교하고 있어요…") : progress.phase === 'preparing' ? tr("업로드할 백업을 검사하고 만들고 있어요…") : progress.phase === 'uploading' ? tr("업로드 확인 {0} / {1} MB", (progress.completed / 1024 / 1024).toFixed(1), ((progress.total ?? 0) / 1024 / 1024).toFixed(1)) : progress.phase === 'verifying' ? tr("업로드한 원본을 다시 읽어 확인하고 있어요…") : progress.phase === 'cleaning' ? tr("이전 드라이브 백업 정리 중 ({0} / {1})…", progress.completed, progress.total ?? 0) : tr("이 기기에 안전하게 저장하고 있어요…")}
        </div>}
        {busy && cancellable && <button className="btn" onClick={() => { operation.current?.abort(); setCancellable(false); }}>{tr("동기화 작업 취소")}</button>}
        {message && <p role="status">{message}</p>}
      </div>
    </div>
  </>;
}
