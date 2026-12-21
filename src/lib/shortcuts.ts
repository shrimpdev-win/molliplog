import type { Settings } from '../state/types';

export const DEFAULT_GLOBAL_SHORTCUTS = { toggle: 'Ctrl+Alt+Space', mini: 'Ctrl+Alt+M' } as const;
export interface GlobalShortcutBindings { toggle: string; mini: string }

const codes = new Map<string, string>(Object.entries({
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';',
  Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`', Backslash: '\\',
}));
for (const key of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') codes.set('Key' + key, key);
for (const key of '0123456789') codes.set('Digit' + key, key);
for (let i = 1; i <= 12; i++) codes.set('F' + i, 'F' + i);
for (const key of ['Space', 'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete', 'Backspace', 'Enter']) {
  codes.set(key, key);
}
const tokens = new Map<string, string>();
for (const [code, key] of codes) {
  tokens.set(key, key);
  if (code.startsWith('Arrow')) tokens.set(code, key);
}

type CaptureResult = { ok: true; value: string } |
  { ok: false; reason: 'modifier-only' | 'needs-modifier' | 'reserved' | 'unsupported' };

function combination(key: string, ctrl: boolean, alt: boolean, shift: boolean): CaptureResult {
  if (!ctrl && !alt && !(shift && /^F\d+$/.test(key))) return { ok: false, reason: 'needs-modifier' };
  if (alt && ((!ctrl && !shift && key === 'F4') || (ctrl && key === 'Delete'))) {
    return { ok: false, reason: 'reserved' };
  }
  return { ok: true, value: [ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift', key].filter(Boolean).join('+') };
}

export function parseGlobalShortcut(raw: string): string | null {
  const modifiers = new Set<string>();
  const parts = raw.trim().split('+');
  const key = tokens.get(parts.pop() ?? '');
  if (!key) return null;
  for (const part of parts) {
    const name = part.toLowerCase();
    const token = name === 'control' ? 'ctrl' : name;
    if (!['ctrl', 'alt', 'shift'].includes(token) || modifiers.has(token)) return null;
    modifiers.add(token);
  }
  const result = combination(key, modifiers.has('ctrl'), modifiers.has('alt'), modifiers.has('shift'));
  return result.ok ? result.value : null;
}

export function resolveGlobalShortcuts(settings: Pick<Settings, 'globalShortcutToggle' | 'globalShortcutMini'>): GlobalShortcutBindings {
  const toggle = parseGlobalShortcut(settings.globalShortcutToggle ?? '') ?? DEFAULT_GLOBAL_SHORTCUTS.toggle;
  const mini = parseGlobalShortcut(settings.globalShortcutMini ?? '') ?? DEFAULT_GLOBAL_SHORTCUTS.mini;
  return toggle === mini ? { ...DEFAULT_GLOBAL_SHORTCUTS } : { toggle, mini };
}

export function shortcutFromKeyboardEvent(event: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): CaptureResult {
  if (/^(Control|Alt|Shift|Meta)(Left|Right)$/.test(event.code)) return { ok: false, reason: 'modifier-only' };
  const key = codes.get(event.code);
  if (!key || event.metaKey) return { ok: false, reason: 'unsupported' };
  return combination(key, event.ctrlKey, event.altKey, event.shiftKey);
}
