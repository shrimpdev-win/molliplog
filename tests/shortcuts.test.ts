import { expect, it } from 'vitest';
import { initialData } from '../src/state/defaults';
import { conflictNames, conflictRows } from '../src/lib/conflictPresentation';
import { assertBackup, sanitize, validateBackup } from '../src/lib/storage';
import { DEFAULT_GLOBAL_SHORTCUTS, parseGlobalShortcut, resolveGlobalShortcuts, shortcutFromKeyboardEvent } from '../src/lib/shortcuts';

const event = (code: string, flags: Partial<KeyboardEvent> = {}) =>
  shortcutFromKeyboardEvent({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...flags });

it('normalizes aliases, modifier order and outer whitespace', () => {
  expect(parseGlobalShortcut(' shift+aLT+Control+ArrowLeft ')).toBe('Ctrl+Alt+Shift+Left');
  for (const key of ['Alt+Shift+F4', 'Ctrl+Alt+F4', 'Shift+F1', 'Shift+F12', 'Ctrl+F']) {
    expect(parseGlobalShortcut(key)).toBe(key);
  }
});

it.each(['', 'Ctrl', 'Ctrl+', 'Ctrl++M', 'Ctrl+ M', 'Ctrl+m', 'Ctrl+Control+A', 'M+Ctrl', 'Alt+A+B',
  'Win+K', 'Space', 'Shift+A', 'Shift+F', 'F1', 'Ctrl+F0', 'Ctrl+F13', 'Alt+F4', 'Ctrl+Alt+Delete',
  'Shift+Alt+Ctrl+Delete', 'Ctrl+KeyM', 'Alt+Tab', 'Ctrl+Escape'])('rejects %s', raw => {
  expect(parseGlobalShortcut(raw)).toBeNull();
});

it('round trips supported physical keys through the parser', () => {
  const codes: Record<string, string> = {
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'",
    Comma: ',', Period: '.', Slash: '/', Backquote: '`', Backslash: '\\',
  };
  for (const key of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') codes['Key' + key] = key;
  for (const key of '0123456789') codes['Digit' + key] = key;
  for (let i = 1; i <= 12; i++) codes['F' + i] = 'F' + i;
  for (const key of ['Space', 'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete', 'Backspace', 'Enter']) codes[key] = key;
  for (const [code, key] of Object.entries(codes)) {
    const value = 'Ctrl+Shift+' + key;
    expect(event(code, { ctrlKey: true, shiftKey: true })).toEqual({ ok: true, value });
    expect(parseGlobalShortcut(value)).toBe(value);
  }
});

it('distinguishes modifiers, unsupported keys, missing modifiers and reserved keys', () => {
  for (const name of ['Control', 'Shift', 'Alt', 'Meta']) for (const side of ['Left', 'Right']) {
    expect(event(name + side, { metaKey: true })).toEqual({ ok: false, reason: 'modifier-only' });
  }
  for (const result of [event('F13'), event('Numpad1'), event('KeyA', { metaKey: true, ctrlKey: true })]) {
    expect(result).toEqual({ ok: false, reason: 'unsupported' });
  }
  for (const result of [event('F8'), event('KeyA', { shiftKey: true }), event('Space')]) {
    expect(result).toEqual({ ok: false, reason: 'needs-modifier' });
  }
  expect(event('F4', { altKey: true })).toEqual({ ok: false, reason: 'reserved' });
  expect(event('Delete', { ctrlKey: true, altKey: true, shiftKey: true })).toEqual({ ok: false, reason: 'reserved' });
  expect(event('F8', { shiftKey: true })).toEqual({ ok: true, value: 'Shift+F8' });
});

it('loads legacy backups and normalizes custom settings', () => {
  const data = initialData();
  expect(resolveGlobalShortcuts(validateBackup(data).settings)).toEqual(DEFAULT_GLOBAL_SHORTCUTS);
  Object.assign(data.settings, { globalShortcutToggle: 'shift+ctrl+Space', globalShortcutMini: 'Alt+F8' });
  assertBackup(data);
  expect(validateBackup(data).settings).toMatchObject({ globalShortcutToggle: 'Ctrl+Shift+Space', globalShortcutMini: 'Alt+F8' });
  expect(resolveGlobalShortcuts(data.settings)).toEqual({ toggle: 'Ctrl+Shift+Space', mini: 'Alt+F8' });
});

it.each([null, 42, '', 'Shift+A', 'Alt+F4'])('rejects invalid backup %s but retains valid sibling locally', invalid => {
  const data = initialData();
  Object.assign(data.settings, { globalShortcutToggle: invalid, globalShortcutMini: 'Alt+F8' });
  expect(() => assertBackup(data)).toThrow();
  expect(() => validateBackup(data)).toThrow();
  const settings = sanitize(data).settings;
  expect(settings).not.toHaveProperty('globalShortcutToggle');
  expect(resolveGlobalShortcuts(settings)).toEqual({ toggle: 'Ctrl+Alt+Space', mini: 'Alt+F8' });
});

it.each([{ globalShortcutToggle: 'alt+ctrl+M' }, { globalShortcutMini: 'Ctrl+Alt+Space' },
  { globalShortcutToggle: 'Alt+ArrowUp', globalShortcutMini: 'alt+Up' }])('rejects and recovers collisions %o', patch => {
  const data = initialData();
  Object.assign(data.settings, patch);
  expect(() => assertBackup(data)).toThrow();
  expect(() => validateBackup(data)).toThrow();
  expect(resolveGlobalShortcuts(data.settings)).toEqual(DEFAULT_GLOBAL_SHORTCUTS);
  const settings = sanitize(data).settings;
  expect(settings).not.toHaveProperty('globalShortcutToggle');
  expect(settings).not.toHaveProperty('globalShortcutMini');
});

it('labels both conflict fields', () => {
  const value = { globalShortcutToggle: 'Ctrl+J', globalShortcutMini: 'Alt+K' };
  const rows = conflictRows({ key: 'projects:p', collection: 'projects', id: 'p', variants: [
    { token: 'a', source: 'local', at: null, deleted: false, value },
  ] }, conflictNames(initialData(), []));
  expect(rows.map(row => row.label)).toEqual(['전역 단축키 · 시작·정지', '전역 단축키 · 미니 모드']);
});
