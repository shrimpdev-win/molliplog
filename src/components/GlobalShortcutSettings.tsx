import { useLayoutEffect, useState, type KeyboardEvent } from 'react';
import { tr } from '../i18n';
import { DEFAULT_GLOBAL_SHORTCUTS, resolveGlobalShortcuts, shortcutFromKeyboardEvent } from '../lib/shortcuts';
import { setGlobalShortcutCaptureActive } from '../state/native-window';
import type { Settings } from '../state/types';

type Action = keyof typeof DEFAULT_GLOBAL_SHORTCUTS;
type Props = {
  enabled: boolean;
  toggle?: string;
  mini?: string;
  onChange: (patch: Partial<Settings>) => void;
};

export function GlobalShortcutSettings({ enabled, toggle, mini, onChange }: Props) {
  const bindings = resolveGlobalShortcuts({ globalShortcutToggle: toggle, globalShortcutMini: mini });
  const custom = bindings.toggle !== DEFAULT_GLOBAL_SHORTCUTS.toggle || bindings.mini !== DEFAULT_GLOBAL_SHORTCUTS.mini;
  const [active, setActive] = useState<Action | null>(null);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    if (!active) return;
    setGlobalShortcutCaptureActive(true);
    return () => setGlobalShortcutCaptureActive(false);
  }, [active]);

  function capture(action: Action | null) {
    setError('');
    setActive(action);
  }

  function keyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (!active) return;
    e.stopPropagation();
    const plain = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey;
    if (plain && e.key === 'Tab') return capture(null);
    e.preventDefault();
    if (e.repeat) return;
    if (plain && e.key === 'Escape') return capture(null);
    const result = shortcutFromKeyboardEvent(e);
    if (!result.ok) {
      if (result.reason === 'modifier-only') return;
      return setError({
        'needs-modifier': tr("Ctrl 또는 Alt와 함께 키를 눌러 주세요."),
        reserved: tr("시스템 예약 단축키는 사용할 수 없어요."),
        unsupported: tr("이 키는 전역 단축키로 사용할 수 없어요."),
      }[result.reason]);
    }
    if (result.value === bindings[active === 'toggle' ? 'mini' : 'toggle']) {
      return setError(tr("같은 전역 단축키는 중복으로 설정할 수 없어요."));
    }
    const value = result.value === DEFAULT_GLOBAL_SHORTCUTS[active] ? undefined : result.value;
    onChange(active === 'toggle' ? { globalShortcutToggle: value } : { globalShortcutMini: value });
    capture(null);
  }

  return <div className="global-shortcut-list" data-enabled={enabled} role="group" aria-label={tr("전역 단축키")}>
    {(['toggle', 'mini'] as const).map(action => {
      const label = action === 'toggle' ? tr("시작·정지") : tr("미니 모드");
      const recording = action === active;
      const text = recording ? tr("키를 누르세요…") : bindings[action];
      return <div className="global-shortcut-row" key={action}>
        <span>{label}</span>
        <button type="button" aria-label={label + ' ' + text} aria-pressed={recording}
          data-shortcut-capture={recording} onKeyDown={keyDown}
          onClick={() => capture(recording ? null : action)} onBlur={() => capture(null)}>{text}</button>
      </div>;
    })}
    {error && <span role="alert">{error}</span>}
    <div className="global-shortcut-foot">
      <span aria-live="polite">{active ? tr("원하는 키 조합을 누르세요 · Esc 취소") : tr("눌러서 원하는 키 조합으로 바꿀 수 있어요.")}</span>
      {custom && <button type="button" onClick={() => onChange({ globalShortcutToggle: undefined, globalShortcutMini: undefined })}>
        {tr("기본값")}
      </button>}
    </div>
  </div>;
}
