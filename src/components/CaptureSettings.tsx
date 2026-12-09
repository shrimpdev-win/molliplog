import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useId, useState } from 'react';
import { isDesktopApp } from '../lib/platform';
import { canChooseCaptureFolder, chooseCaptureDirectory, getCaptureLocation, openCaptureDirectory, resetCaptureDirectory, type CaptureLocation } from '../lib/captureLocation';

function formatCaptureError(error: unknown): string {
  const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  const trimmed = raw.trim();
  if (!trimmed) return tr("사진 저장 설정을 확인하지 못했어요.");
  const rawPattern = /\(os error\s+\d+\)|\b(?:access is denied|permission denied|the system cannot find|no such file)\b/i;
  if (rawPattern.test(trimmed)) {
    const prefix = trimmed.split(/:\s+/)[0]?.trim() ?? '';
    if (prefix.length >= 2 && !/^[a-z]:/i.test(prefix) && !/[\\/]/.test(prefix) && !rawPattern.test(prefix)) {
      return prefix;
    }
    return tr("사진 저장 설정을 확인하지 못했어요.");
  }
  return trimmed;
}

export function CaptureSettings() {
  useLocale();
  const id = useId();
  const [location, setLocation] = useState<CaptureLocation | null>(null);
  const [busy, setBusy] = useState(isDesktopApp);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const run = async (action: () => Promise<CaptureLocation | null | void>, success = '') => {
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await action();
      if (result) setLocation(result);
      if (result !== null) setMessage(success);
    } catch (error) { setError(formatCaptureError(error)); }
    finally { setBusy(false); }
  };
  useEffect(() => { if (isDesktopApp) void run(getCaptureLocation); }, []);
  return <section className="panel capture-settings" aria-labelledby="capture-settings">
    <h2 id="capture-settings">{tr("사진 저장")}</h2>
    {isDesktopApp ? <>
      <p className="muted">{tr("타임 인증과 미니 모드 캡처를 저장할 폴더예요. 기본값은 사진 폴더의 스크린샷 폴더이며, Windows에서 위치를 옮겼다면 그 위치를 사용해요.")}</p>
      <div className="field">
        <label htmlFor={id}>{tr("현재 저장 폴더")}</label>
        <textarea id={id} className="text-input capture-path" readOnly rows={3} value={location?.directory ?? (busy ? tr("저장 위치를 확인하고 있어요…") : '')} />
        {location && <p className="muted">{location.custom ? tr("직접 선택한 폴더") : tr("기본 스크린샷 폴더")}</p>}
      </div>
      <div className="btn-row">
        {canChooseCaptureFolder && <button className="btn" disabled={busy} onClick={() => void run(chooseCaptureDirectory, tr("이제 선택한 폴더에 사진을 저장해요."))}>{tr("저장 폴더 변경")}</button>}
        <button className="btn" disabled={busy || !location} onClick={() => void run(openCaptureDirectory)}>{tr("저장 폴더 열기")}</button>
        {location?.custom && <button className="btn" disabled={busy} onClick={() => void run(resetCaptureDirectory, tr("기본 스크린샷 폴더로 변경했어요."))}>{tr("기본 폴더로 되돌리기")}</button>}
      </div>
      <p className="muted">{tr("이 컴퓨터에만 적용돼요. 이미 저장한 사진은 원래 폴더에 남아요.")}</p>
      {error && <><p role="alert">{error}</p><button className="btn small" disabled={busy} onClick={() => void run(getCaptureLocation)}>{tr("저장 위치 다시 확인")}</button></>}
      {message && <p role="status">{message}</p>}
    </> : <p className="muted">{tr("웹에서는 브라우저의 다운로드 설정에 따라 사진을 저장해요. Windows 앱에서는 스크린샷 폴더를 기본으로 사용하고 저장 폴더를 직접 고를 수 있어요.")}</p>}
  </section>;
}
