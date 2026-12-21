import { afterEach, expect, it, vi } from 'vitest';
import { setLocale } from '../src/i18n';
import { configureNativeShortcuts } from '../src/lib/platform';
import { applyShortcutPreference, formatShortcutNotice, isGlobalShortcutCaptureActive,
  setGlobalShortcutCaptureActive, subscribeGlobalShortcutCapture } from '../src/state/native-window';

vi.mock('../src/lib/platform', () => ({ configureNativeShortcuts: vi.fn() }));

const conflict = 'Ctrl+Alt+M 단축키는 다른 프로그램에서 이미 사용 중이에요.';
const english = 'The Ctrl+Alt+M shortcut is already in use by another app.';
const ipc = '전역 단축키를 설정하지 못했어요. 앱을 다시 시작해 주세요.';

afterEach(() => { setLocale('ko'); setGlobalShortcutCaptureActive(false); });

it.each([
  ['ko', '같은 전역 단축키는 중복으로 설정할 수 없어요. 지원하지 않는 전역 단축키 조합이에요: Alt+F4'],
  ['en', 'Global shortcuts cannot use the same key combination. Unsupported global shortcut combination: Alt+F4'],
  ['ja', '同じグローバルショートカットは重複して設定できません。 対応していないグローバルショートカットの組み合わせです：Alt+F4'],
  ['zh', '不能为全局快捷键设置相同的按键组合。 不支持的全局快捷键组合：Alt+F4'],
] as const)('localizes duplicate and unsupported shortcuts in %s', (locale, expected) => {
  setLocale(locale);
  expect(formatShortcutNotice(['같은 전역 단축키는 중복으로 설정할 수 없어요.', '지원하지 않는 전역 단축키 조합이에요: Alt+F4'])).toBe(expected);
});

it('suspends during capture and restores the latest bindings without a success toast', async () => {
  const toast = vi.fn();
  const bindings = { toggle: 'Ctrl+J', mini: 'Alt+F8' };
  const configure = vi.mocked(configureNativeShortcuts).mockClear().mockResolvedValue([]);
  const listener = vi.fn();
  const unsubscribe = subscribeGlobalShortcutCapture(listener);
  setGlobalShortcutCaptureActive(true);
  setGlobalShortcutCaptureActive(true);
  expect(isGlobalShortcutCaptureActive()).toBe(true);
  const cleanup = applyShortcutPreference(true, toast, bindings);
  await Promise.resolve();
  cleanup();
  setGlobalShortcutCaptureActive(false);
  const dispose = applyShortcutPreference(true, toast, bindings);
  await Promise.resolve();
  dispose();
  unsubscribe();
  setGlobalShortcutCaptureActive(true);
  expect(listener.mock.calls).toEqual([[true], [false]]);
  expect(configure.mock.calls).toEqual([[false], [true, bindings]]);
  expect(toast).not.toHaveBeenCalled();
});

it('drops blank and duplicate notices while preserving order and complete sentences', () => {
  expect(formatShortcutNotice([])).toBeNull();
  expect(formatShortcutNotice([' ', ''])).toBeNull();
  expect(formatShortcutNotice([conflict, '', ipc, ' ' + conflict])).toBe(conflict + ' ' + ipc);
  expect(formatShortcutNotice([ipc])).toBe(ipc);
});

it.each([
  ['ko', conflict],
  ['en', english],
  ['ja', 'Ctrl+Alt+M ショートカットは他のアプリで使用中です。'],
  ['zh', 'Ctrl+Alt+M 快捷键已被其他应用占用。'],
] as const)('localizes Korean errors and preserves English sentences in %s', (locale, expected) => {
  setLocale(locale);
  expect(formatShortcutNotice([conflict])).toBe(expected);
  expect(formatShortcutNotice([english])).toBe(english);
});

it('deduplicates after translation and distinguishes registration from removal', () => {
  setLocale('en');
  expect(formatShortcutNotice([conflict, english])).toBe(english);
  expect(formatShortcutNotice([
    'Ctrl+Alt+Space, Ctrl+Alt+M 전역 단축키를 등록하지 못했어요.',
    'Ctrl+Alt+M 전역 단축키를 해제하지 못했어요.',
  ])).toBe('Failed to register the Ctrl+Alt+Space, Ctrl+Alt+M global shortcut. Failed to disable the Ctrl+Alt+M global shortcut.');
});

it('only shows errors from the active shortcut effect', async () => {
  const toast = vi.fn();
  vi.mocked(configureNativeShortcuts).mockResolvedValueOnce([conflict]).mockResolvedValueOnce([ipc]);
  const dispose = applyShortcutPreference(true, toast);
  dispose();
  const cleanup = applyShortcutPreference(false, toast);
  await Promise.resolve();
  expect(toast.mock.calls).toEqual([[ipc]]);
  cleanup();
});
