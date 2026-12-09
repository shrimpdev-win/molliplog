import { tr } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { downloadCsv } from '../lib/dataJobs';
import type { CsvJob } from '../lib/data-work';
import { useDataView } from '../state/store';

export function useCsvExport() {
  const { toast } = useDataView();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  const send = async (filename: string, job: Omit<CsvJob, 'kind'>) => {
    active.current?.abort();
    const controller = new AbortController(); active.current = controller;
    setBusy(true); setError('');
    try {
      await downloadCsv(filename, job, controller.signal);
      if (active.current === controller && !controller.signal.aborted) {
        toast(tr("CSV 파일을 저장했어요"));
      }
    }
    catch (reason) { if (active.current === controller && !controller.signal.aborted) setError(reason instanceof Error ? reason.message : tr("CSV를 만들지 못했어요.")); }
    finally { if (active.current === controller) { active.current = null; setBusy(false); } }
  };
  return { busy, error, send, cancel: () => active.current?.abort() };
}
