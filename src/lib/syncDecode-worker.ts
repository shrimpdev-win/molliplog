import { tr, setLocale, resolveLocale, type Locale } from '../i18n';
import type { Data } from '../state/types';
import { decodeSyncBackup, encodeSyncBackup, verifySyncBackup } from './syncFormat';

let expected: Data | undefined;
self.onmessage = (event: MessageEvent<({ kind: 'decode'; text: string } | { kind: 'encode'; data: Data } | { kind: 'verify'; text: string }) & { locale?: Locale }>) => {
  setLocale(resolveLocale(event.data.locale));
  try {
    if (event.data.kind === 'decode') self.postMessage({ ok: true, data: decodeSyncBackup(event.data.text) });
    else if (event.data.kind === 'encode') {
      const encoded = encodeSyncBackup(event.data.data); expected = encoded.data;
      self.postMessage({ ok: true, bytes: encoded.bytes }, { transfer: [encoded.bytes.buffer] });
    } else {
      if (!expected) throw new Error(tr("업로드 자료를 먼저 준비해 주세요."));
      verifySyncBackup(event.data.text, expected); self.postMessage({ ok: true });
    }
  }
  catch (error) { self.postMessage({ ok: false, error: error instanceof Error ? error.message : tr("백업 형식을 확인하지 못했어요.") }); }
};
