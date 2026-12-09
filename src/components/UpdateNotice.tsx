import { useEffect, useId, useRef } from 'react';
import { getIntlLocale, tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useStore } from '../state/store';
import { useUpdate } from '../state/update';
import { Icon } from './Icon';
import { Popover } from './Popover';

function UpdateArrowIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 4v11M6.5 10.5L12 16l5.5-5.5M6 20h12"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 디스코드 정통형(1안): 제목 표시줄 초록 ↓ 버튼 + 클릭 시 새 버전 안내 팝오버 */
export function TitleBarUpdateButton() {
  useLocale();
  const { state } = useStore();
  const {
    currentVersion,
    release,
    hasVisibleUpdate,
    popoverOpen,
    setPopoverOpen,
    dismissForSession,
    skipVersion,
    setAutoCheck,
    openDownloadPage,
  } = useUpdate();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const hasRunningTimer = state.timers.some((t) => t.running);

  useEffect(() => {
    if (popoverOpen && hasVisibleUpdate) {
      bodyRef.current?.focus({ preventScroll: true });
    }
  }, [popoverOpen, hasVisibleUpdate]);

  useEffect(() => {
    if (!hasVisibleUpdate && popoverOpen) setPopoverOpen(false);
  }, [hasVisibleUpdate, popoverOpen, setPopoverOpen]);

  if (!hasVisibleUpdate || !release) return null;

  const closeAndReturnFocus = () => {
    setPopoverOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="tb-btn tb-upd"
        data-running={hasRunningTimer ? 'true' : undefined}
        aria-label={tr("새 버전 v{0} 안내", release.version)}
        aria-haspopup="dialog"
        aria-expanded={popoverOpen}
        data-tip={popoverOpen ? undefined : tr("새 버전 v{0}", release.version)}
        onClick={() => setPopoverOpen(!popoverOpen)}
      >
        <UpdateArrowIcon size={13} />
      </button>
      {popoverOpen && (
        <Popover
          anchor={buttonRef}
          role="dialog"
          label={tr("새 버전 안내")}
          className="update-popover"
          onClose={(reason) => {
            setPopoverOpen(false);
            if (reason === 'escape') buttonRef.current?.focus({ preventScroll: true });
          }}
        >
          <div ref={bodyRef} className="upd-pop-body" tabIndex={-1} aria-labelledby={headingId}>
            <div className="upd-pop-head">
              <span className="upd-badge-ico" aria-hidden="true">
                <UpdateArrowIcon size={14} />
              </span>
              <h2 id={headingId}>{tr("새 버전이 나왔어요")}</h2>
              <button
                type="button"
                className="upd-close"
                aria-label={tr("닫기")}
                onClick={closeAndReturnFocus}
              >
                <Icon name="close" size={14} />
              </button>
            </div>

            <div className="upd-ver-row">
              <span className="upd-chip-old num">v{currentVersion}</span>
              <span className="upd-ver-arrow" aria-hidden="true">→</span>
              <span className="upd-chip-new num">v{release.version}</span>
              {release.date && <span className="upd-date num">{release.date}</span>}
            </div>

            <button
              type="button"
              className="upd-cta"
              onClick={() => void openDownloadPage()}
            >
              <span>{tr("개발새우에서 받기")}</span>
              <span className="upd-ext" aria-hidden="true">↗</span>
            </button>

            <div className="upd-optout-row">
              <button type="button" className="btn small upd-secondary" onClick={dismissForSession}>
                {tr("나중에")}
              </button>
              <button
                type="button"
                className="btn small upd-secondary"
                onClick={() => skipVersion(release.version)}
              >
                {tr("이번 버전 건너뛰기")}
              </button>
            </div>
            <div className="upd-optout-foot">
              <button
                type="button"
                className="text-btn upd-mute"
                onClick={() => setAutoCheck(false, { fromPopover: true })}
              >
                {tr("자동 확인 끄기")}
              </button>
            </div>
          </div>
        </Popover>
      )}
    </>
  );
}

/** 미니 모드 모서리의 작은 초록 ↓ 배지. 누르면 큰 창으로 돌아가며 업데이트 팝오버를 연다. */
export function MiniUpdateButton() {
  useLocale();
  const { release, hasVisibleUpdate, openFromMini } = useUpdate();
  if (!hasVisibleUpdate || !release) return null;
  return (
    <button
      type="button"
      className="mini-expand mini-update-btn"
      aria-label={tr("새 버전 v{0} 보기", release.version)}
      title={tr("새 버전 v{0}", release.version)}
      onClick={openFromMini}
    >
      <UpdateArrowIcon size={12} />
    </button>
  );
}

function formatCheckedAt(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat(getIntlLocale(), {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleTimeString();
  }
}

/** 설정 화면 업데이트 카드: 수동 확인, 자동 확인 스위치, 건너뛴 버전 복구 */
export function UpdateSettings() {
  useLocale();
  const {
    currentVersion,
    prefs,
    status,
    release,
    error,
    hasNewerRelease,
    isSkipped,
    dismissedForSession,
    checkNow,
    clearSkippedVersion,
    setAutoCheck,
    openDownloadPage,
  } = useUpdate();
  const toggleId = useId();

  const statusBadge = status === 'checking'
    ? tr("확인 중…")
    : hasNewerRelease && release
      ? isSkipped
        ? tr("v{0} 건너뜀", release.version)
        : tr("새 버전 v{0}", release.version)
      : status === 'upToDate'
        ? tr("최신 버전")
        : null;

  return (
    <div className="panel update-settings-panel" id="update-settings">
      <h2>{tr("업데이트")}</h2>

      <div className="field-row upd-settings-ver">
        <span className="lbl">{tr("현재 버전")}</span>
        <div className="upd-settings-badges">
          <span className="upd-chip-old num">v{currentVersion}</span>
          {statusBadge && (
            <span
              className={'upd-status-pill' + (hasNewerRelease && !isSkipped ? ' available' : '')}
              role="status"
            >
              {statusBadge}
            </span>
          )}
        </div>
      </div>

      {hasNewerRelease && release && (
        <div className="upd-settings-card">
          <div className="upd-ver-row">
            <span className="upd-chip-new num">v{release.version}</span>
            {release.date && <span className="upd-date num">{release.date}</span>}
          </div>
          <div className="upd-settings-cta-row">
            <button
              type="button"
              className="upd-cta"
              onClick={() => void openDownloadPage()}
            >
              <span>{tr("개발새우에서 받기")}</span>
              <span className="upd-ext" aria-hidden="true">↗</span>
            </button>
            {isSkipped && (
              <button type="button" className="btn small" onClick={clearSkippedVersion}>
                {tr("알림 다시 켜기")}
              </button>
            )}
          </div>
          {isSkipped && (
            <p className="muted">{tr("이 버전의 제목 표시줄 알림을 건너뛰었어요.")}</p>
          )}
          {!isSkipped && dismissedForSession && prefs.autoCheck && (
            <p className="muted">{tr("이번 실행에서는 제목 표시줄 알림을 숨겼어요.")}</p>
          )}
        </div>
      )}

      {status === 'error' && error && (
        <p className="settings-error" role="alert">{error}</p>
      )}

      <div className="field-row">
        <span className="lbl" id={toggleId}>{tr("새 버전 자동 확인")}</span>
        <button
          type="button"
          className="toggle"
          role="switch"
          aria-checked={prefs.autoCheck}
          aria-labelledby={toggleId}
          onClick={() => setAutoCheck(!prefs.autoCheck)}
        >
          <span />
        </button>
      </div>
      <p className="muted">
        {tr("앱을 켤 때 개발새우에서 새 버전만 가볍게 확인해요. 끄면 직접 확인할 때만 연결돼요.")}
      </p>

      <div className="upd-check-row">
        <button
          type="button"
          className="btn small"
          disabled={status === 'checking'}
          onClick={() => void checkNow()}
        >
          {status === 'checking' ? tr("확인 중…") : tr("지금 확인")}
        </button>
        {prefs.lastCheckedAt !== null && (
          <span className="muted num">
            {tr("마지막 확인 · {0}", formatCheckedAt(prefs.lastCheckedAt))}
          </span>
        )}
      </div>
    </div>
  );
}
