import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useSyncExternalStore } from 'react';
const DEFAULTS = { kpis: true, charts: true, breakdown: true, insights: true, character: true };
const KEY = 'molliplog:panels:v1';
type Panels = typeof DEFAULTS;
let current: Panels = { ...DEFAULTS };
try {
  const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  for (const key of Object.keys(DEFAULTS) as (keyof Panels)[]) if (typeof stored[key] === 'boolean') current[key] = stored[key];
} catch { /* Use defaults when preferences are unavailable. */ }
const listeners = new Set<() => void>();
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function usePanels(): [Panels, (key: keyof Panels, value: boolean) => void] {
  const value = useSyncExternalStore(subscribe, () => current);
  return [value, (key, next) => {
    current = { ...current, [key]: next };
    try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* Current selection remains active. */ }
    listeners.forEach((listener) => listener());
  }];
}
export function PanelOptions({ keys }: { keys?: (keyof Panels)[] } = {}) {
  useLocale();
  const [panels, setPanel] = usePanels();
  const labels: Record<keyof Panels, string> = { kpis: tr("핵심 수치"), charts: tr("기간 차트"), breakdown: tr("프로젝트·도구별"), insights: tr("인사이트"), character: tr("캐릭터 표시") };
  return <details className="panel-options"><summary>{tr("표시할 정보 선택")}</summary>{(keys ?? Object.keys(labels) as (keyof Panels)[]).map((key) => <label key={key}><input type="checkbox" checked={panels[key]} onChange={(e) => setPanel(key, e.target.checked)} />{labels[key]}</label>)}</details>;
}
