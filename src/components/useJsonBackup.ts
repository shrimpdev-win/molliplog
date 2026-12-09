import { tr } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { downloadJsonBackup } from '../lib/dataJobs';
import { useDataView } from '../state/store';
import type { Data } from '../state/types';

/** Keep export work independent of saving, including when storage is blocked. */
export function useJsonBackup() {
  const { toast } = useDataView();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  const send = async (filename: string, data: Data) => {
    active.current?.abort();
    const controller = new AbortController(); active.current = controller;
    setBusy(true); setError('');
    try {
      await downloadJsonBackup(filename, data, controller.signal);
      if (active.current === controller && !controller.signal.aborted) {
        toast(tr("백업 파일을 저장했어요"));
      }
    }
    catch (reason) {
      if (active.current === controller && !controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : tr("백업을 만들지 못했어요. 다시 시도해 주세요."));
      }
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  };
  return { busy, error, send, cancel: () => active.current?.abort() };
}
