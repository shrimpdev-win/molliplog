import { tr, setLocale, resolveLocale, type Locale } from '../i18n';
import { executeDataJob, type DataJob } from './data-work';
import { prepareMerge, type BackupSource, type MergeChoices } from './merge';
import type { Data } from '../state/types';

type MergeMessage = { kind: 'prepare-merge'; local: Data; remote: BackupSource[] } | { kind: 'resolve-merge'; choices: MergeChoices };
let mergePlan: ReturnType<typeof prepareMerge> | undefined;
self.onmessage = async (event: MessageEvent<(DataJob | MergeMessage) & { locale?: Locale }>) => {
  setLocale(resolveLocale(event.data.locale));
  try {
    if (event.data.kind === 'prepare-merge') {
      mergePlan = prepareMerge(event.data.local, event.data.remote); self.postMessage({ ok: true, ready: true });
    } else if (event.data.kind === 'resolve-merge') {
      if (!mergePlan) throw new Error(tr("병합 자료를 먼저 읽어 주세요."));
      self.postMessage({ ok: true, value: mergePlan(event.data.choices) });
    } else {
      const value = await executeDataJob(event.data);
      // A native commit transfers UTF-8 bytes, never a second cloned history.
      if (value instanceof Uint8Array) self.postMessage({ ok: true, value }, { transfer: [value.buffer] });
      else self.postMessage({ ok: true, value });
    }
  }
  catch (error) { self.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) }); }
};
