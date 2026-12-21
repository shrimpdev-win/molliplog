import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Monitor } from '@tauri-apps/api/window';

const native = vi.hoisted(() => ({ window: null as unknown as ReturnType<typeof fakeWindow>, monitors: [] as Monitor[], invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => native.window,
  availableMonitors: async () => native.monitors,
  LogicalSize: class {
    constructor(public width: number, public height: number) {}
  },
  PhysicalSize: class { constructor(public width: number, public height: number) {} },
  PhysicalPosition: class { constructor(public x: number, public y: number) {} },
  ProgressBarStatus: { None: 'none', Normal: 'normal', Paused: 'paused' },
}));

function fakeWindow(maximized = false) {
  const original = { size: { width: 360, height: 760 }, position: { x: 120, y: 80 } };
  let bounds = structuredClone(original);
  let pinned = false;
  let minimized = false;
  let min = { width: 300, height: 520 };
  let max: { width: number; height: number } | null = { width: 360, height: 760 };
  let resizable = true;
  let restored = structuredClone(original);
  if (maximized) bounds = { size: { width: 1920, height: 1080 }, position: { x: 0, y: 0 } };
  return {
    innerSize: vi.fn(async () => ({ ...bounds.size })),
    outerPosition: vi.fn(async () => ({ ...bounds.position })),
    isMaximized: vi.fn(async () => maximized),
    isMinimized: vi.fn(async () => minimized),
    isAlwaysOnTop: vi.fn(async () => pinned),
    scaleFactor: vi.fn(async () => 1),
    minimize: vi.fn(async () => { minimized = true; }),
    setMinSize: vi.fn(async (value: { width: number; height: number }) => { min = { width: value.width, height: value.height }; }),
    setMaxSize: vi.fn(async (value: { width: number; height: number } | null) => { max = value ? { ...value } : null; }),
    setResizable: vi.fn(async (value: boolean) => { resizable = value; }),
    setSize: vi.fn(async (value: { width: number; height: number }) => { bounds.size = { width: value.width, height: value.height }; }),
    setPosition: vi.fn(async (value: { x: number; y: number }) => { bounds.position = { x: value.x, y: value.y }; }),
    setAlwaysOnTop: vi.fn(async (value: boolean) => { pinned = value; }),
    destroy: vi.fn(async () => {}),
    hide: vi.fn(async () => {}),
    setTitle: vi.fn(async (_title: string) => {}),
    setProgressBar: vi.fn(async (_value: { status: string; progress?: number }) => {}),
    onCloseRequested: vi.fn(async (_handler: (event: { preventDefault: () => void }) => void) => vi.fn()),
    onResized: vi.fn(async (_handler: (event: { payload: { width: number; height: number } }) => void) => vi.fn()),
    onMoved: vi.fn(async (_handler: () => void) => vi.fn()),
    maximize: vi.fn(async () => {
      restored = structuredClone(bounds);
      maximized = true;
      bounds = { size: { width: 1920, height: 1080 }, position: { x: 0, y: 0 } };
    }),
    unmaximize: vi.fn(async () => { maximized = false; bounds = structuredClone(restored); }),
    current: () => ({ ...structuredClone(bounds), pinned, maximized, min: { ...min }, max, resizable }),
    original,
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {}, confirm: vi.fn(() => true), dispatchEvent: vi.fn() });
  const memory = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value) });
  vi.stubGlobal('navigator', { userAgent: 'Windows', platform: 'Win32', maxTouchPoints: 0 });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  native.window = fakeWindow();
  native.monitors = [];
  native.invoke.mockReset().mockResolvedValue(undefined);
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('configureNativeShortcuts', () => {
  it('serializes rapid toggles until each IPC settles', async () => {
    const { configureNativeShortcuts } = await import('../src/lib/platform');
    let finishFirst!: (errors: string[]) => void;
    let finishSecond!: (errors: string[]) => void;
    native.invoke
      .mockReturnValueOnce(new Promise<string[]>(resolve => { finishFirst = resolve; }))
      .mockReturnValueOnce(new Promise<string[]>(resolve => { finishSecond = resolve; }))
      .mockResolvedValueOnce([]);
    const shortcuts = { toggle: 'Ctrl+Shift+Space', mini: 'Alt+F8' };
    const calls = [configureNativeShortcuts(true), configureNativeShortcuts(false), configureNativeShortcuts(true, shortcuts)];
    await Promise.resolve();
    expect(native.invoke.mock.calls).toEqual([['configure_native_shortcuts', { enabled: true }]]);
    finishFirst(['first']);
    await calls[0];
    expect(native.invoke).toHaveBeenCalledTimes(2);
    expect(native.invoke).toHaveBeenLastCalledWith('configure_native_shortcuts', { enabled: false });
    finishSecond(['second']);
    expect(await Promise.all(calls)).toEqual([['first'], ['second'], []]);
    expect(native.invoke).toHaveBeenCalledTimes(3);
    expect(native.invoke).toHaveBeenLastCalledWith('configure_native_shortcuts', { enabled: true, ...shortcuts });
  });

  it('returns a fallback and continues after a rejected IPC', async () => {
    const { configureNativeShortcuts } = await import('../src/lib/platform');
    native.invoke.mockRejectedValueOnce(new Error('IPC')).mockResolvedValueOnce([]);
    expect(await Promise.all([configureNativeShortcuts(false), configureNativeShortcuts(true)]))
      .toEqual([['전역 단축키를 설정하지 못했어요. 앱을 다시 시작해 주세요.'], []]);
    expect(native.invoke).toHaveBeenCalledTimes(2);
  });

  it('skips IPC in a browser', async () => {
    vi.stubGlobal('window', {});
    const { configureNativeShortcuts } = await import('../src/lib/platform');
    expect(await configureNativeShortcuts(true)).toEqual([]);
    expect(native.invoke).not.toHaveBeenCalled();
  });
});

it('keeps the window title current and backs off when the OS tray times out', async () => {
  vi.useFakeTimers();
  native.invoke.mockRejectedValueOnce(new Error('OS tray timed out'));
  const { winSetTitle } = await import('../src/lib/platform');
  expect(await winSetTitle('25:00')).toBe(true);
  expect(await winSetTitle('24:59')).toBe(true);
  expect(native.window.setTitle).toHaveBeenLastCalledWith('24:59');
  expect(native.invoke).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(native.invoke).toHaveBeenCalledTimes(2);
  expect(native.invoke).toHaveBeenLastCalledWith('update_tray_tooltip', { title: '24:59' });
  expect(await winSetTitle('24:00')).toBe(true);
  expect(native.invoke).toHaveBeenCalledTimes(3);
});

it('does not queue shell updates while an earlier tray request is still pending', async () => {
  let finish!: () => void;
  native.invoke.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const { winSetTitle } = await import('../src/lib/platform');
  const pending = winSetTitle('25:00');
  await Promise.resolve();
  expect(await winSetTitle('24:59')).toBe(true);
  expect(native.window.setTitle).toHaveBeenLastCalledWith('24:59');
  expect(native.invoke).toHaveBeenCalledTimes(1);
  finish();
  expect(await pending).toBe(true);
  expect(native.invoke).toHaveBeenCalledTimes(2);
  expect(native.invoke).toHaveBeenLastCalledWith('update_tray_tooltip', { title: '24:59' });
});

it('a delayed older window response cannot replace the latest tray title', async () => {
  let finish!: () => void;
  native.window.setTitle.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const { winSetTitle } = await import('../src/lib/platform');
  const older = winSetTitle('25:00');
  expect(await winSetTitle('일시정지')).toBe(true);
  finish();
  expect(await older).toBe(true);
  expect(native.invoke).toHaveBeenCalledTimes(1);
  expect(native.invoke).toHaveBeenLastCalledWith('update_tray_tooltip', { title: '일시정지' });
});

describe('desktop mini mode', () => {
  it('scales every mini design in both directions and preserves moved and normal bounds', async () => {
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    for (const [layout, width, height] of [['classic', 280, 72], ['balanced', 348, 112], ['companion', 320, 176]] as const) {
      await enterMiniWindow(layout, 100);
      await native.window.setPosition({ x: 600, y: 400 });
      await enterMiniWindow(layout, 75);
      const scaled = { width: width * .75, height: height * .75 };
      expect(native.window.current()).toMatchObject({ size: scaled, min: scaled, max: scaled, position: { x: 600, y: 400 }, resizable: false });
      await enterMiniWindow(layout, 150);
      expect(native.window.current().size).toEqual({ width: width * 1.5, height: height * 1.5 });
      await enterMiniWindow(layout, 10);
      expect(native.window.current().size).toEqual({ width: width * .5, height: height * .5 });
    }
    await exitMiniWindow(false);
    expect(native.window.current()).toMatchObject({ ...native.window.original, resizable: true });
  });

  it('rolls back failed scaling and restores the saved percentage after a webview reload', async () => {
    let platform = await import('../src/lib/platform');
    await platform.enterMiniWindow('companion', 80);
    native.window.setSize.mockRejectedValueOnce(new Error('resize failed'));
    expect(await platform.enterMiniWindow('companion', 70)).toBe(false);
    expect(native.window.current()).toMatchObject({ size: { width: 256, height: 140.8 }, min: { width: 256, height: 140.8 } });
    vi.resetModules();
    platform = await import('../src/lib/platform');
    await native.window.setSize({ width: 360, height: 760 });
    await platform.enterMiniWindow('companion', 80);
    expect(native.window.current().size).toEqual({ width: 256, height: 140.8 });
    await platform.exitMiniWindow(false);
    expect(native.window.current()).toMatchObject(native.window.original);
  });

  it('changes among all three designs without replacing the original normal bounds', async () => {
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    for (const [layout, width, height] of [['classic', 280, 72], ['balanced', 348, 112], ['companion', 320, 176], ['classic', 280, 72]] as const) {
      expect(await enterMiniWindow(layout)).toBe(true);
      expect(native.window.current()).toMatchObject({ size: { width, height }, min: { width, height }, pinned: true });
    }
    expect(await exitMiniWindow(false)).toBe(true);
    expect(native.window.current()).toMatchObject({ ...native.window.original, pinned: false });
  });

  it('rolls back a failed design resize and can retry it', async () => {
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    await enterMiniWindow('classic');
    native.window.setSize.mockRejectedValueOnce(new Error('resize failed'));
    expect(await enterMiniWindow('balanced')).toBe(false);
    expect(native.window.current()).toMatchObject({ size: { width: 280, height: 72 }, min: { width: 280, height: 72 } });
    expect(await enterMiniWindow('balanced')).toBe(true);
    expect(native.window.current()).toMatchObject({ size: { width: 348, height: 112 } });
    expect(await exitMiniWindow(false)).toBe(true);
  });
  it('restores user bounds and pin preference instead of fixed defaults', async () => {
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    expect(await enterMiniWindow()).toBe(true);
    expect(native.window.current()).toMatchObject({ size: { width: 320, height: 176 }, pinned: true });
    await native.window.setPosition({ x: 500, y: 400 });
    expect(await exitMiniWindow(false)).toBe(true);
    expect(native.window.current()).toMatchObject({ ...native.window.original, pinned: false, min: { width: 300, height: 520 }, max: { width: 360, height: 760 }, resizable: true });
  });

  it('returns an old maximized session to the fixed portrait width', async () => {
    native.window = fakeWindow(true);
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    await enterMiniWindow();
    await exitMiniWindow(true);
    expect(native.window.current()).toMatchObject({ maximized: false, pinned: true });
    expect(native.window.current()).toMatchObject(native.window.original);
  });

  it('normalizes an old wide window while preserving its position and height', async () => {
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    await native.window.setSize({ width: 1120, height: 800 });
    await enterMiniWindow('balanced');
    expect(native.window.current().size).toEqual({ width: 348, height: 112 });
    await exitMiniWindow(false);
    expect(native.window.current()).toMatchObject({ size: { width: 360, height: 760 }, position: native.window.original.position });
  });

  it('serializes overlapping enter and exit requests', async () => {
    let release!: (value: boolean) => void;
    native.window.isMaximized.mockImplementationOnce(() => new Promise<boolean>((resolve) => { release = resolve; }));
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    const entering = enterMiniWindow();
    await Promise.resolve();
    const exiting = exitMiniWindow(false);
    await Promise.resolve();
    expect(native.window.setSize).not.toHaveBeenCalled();
    release(false);
    expect(await Promise.all([entering, exiting])).toEqual([true, true]);
    expect(native.window.current()).toMatchObject({ ...native.window.original, pinned: false });
  });

  it('does not overwrite the normal snapshot on repeated enter', async () => {
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    await enterMiniWindow();
    await enterMiniWindow();
    await exitMiniWindow(false);
    expect(native.window.current()).toMatchObject(native.window.original);
  });

  it('rolls back partial entry failure and permits a retry', async () => {
    native.window.setAlwaysOnTop.mockRejectedValueOnce(new Error('native error'));
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    expect(await enterMiniWindow()).toBe(false);
    expect(native.window.current()).toMatchObject({ ...native.window.original, pinned: false });
    expect(await enterMiniWindow()).toBe(true);
    expect(await exitMiniWindow(false)).toBe(true);
  });

  it('keeps mini mode on a failed exit and restores the original on retry', async () => {
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    await enterMiniWindow();
    native.window.setPosition.mockRejectedValueOnce(new Error('native error'));
    expect(await exitMiniWindow(false)).toBe(false);
    expect(native.window.current()).toMatchObject({ size: { width: 320, height: 176 }, pinned: true, min: { width: 320, height: 176 } });
    expect(await exitMiniWindow(false)).toBe(true);
    expect(native.window.current()).toMatchObject(native.window.original);
  });

  it('supports browser preview without native calls', async () => {
    vi.stubGlobal('window', {});
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    expect(await enterMiniWindow()).toBe(true);
    expect(await exitMiniWindow(false)).toBe(true);
    expect(native.window.innerSize).not.toHaveBeenCalled();
  });

  it('does not call desktop APIs on iPad desktop user agents', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5 });
    const { isDesktopApp, enterMiniWindow } = await import('../src/lib/platform');
    expect(isDesktopApp).toBe(false);
    expect(await enterMiniWindow()).toBe(true);
    expect(native.window.innerSize).not.toHaveBeenCalled();
  });

  it('survives a WebView reload without forgetting original bounds', async () => {
    await (await import('../src/lib/platform')).enterMiniWindow();
    // Some WebView reloads reset the OS window independently of sessionStorage.
    await native.window.setSize({ width: 1120, height: 760 });
    await native.window.setPosition({ x: 400, y: 136 });
    vi.resetModules();
    const restored = await import('../src/lib/platform');
    expect(restored.getInitialMiniMode()).toBe(true);
    expect(await restored.enterMiniWindow()).toBe(true);
    expect(native.window.current()).toMatchObject({ size: { width: 320, height: 176 }, position: native.window.original.position, pinned: true });
    expect(await restored.exitMiniWindow(false)).toBe(true);
    expect(native.window.current()).toMatchObject(native.window.original);
    expect(restored.getInitialMiniMode()).toBe(false);
  });

  it('restores position before physical size across DPI boundaries', async () => {
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    await enterMiniWindow();
    native.window.setPosition.mockClear(); native.window.setSize.mockClear();
    await exitMiniWindow(false);
    expect(native.window.setPosition.mock.invocationCallOrder[0]).toBeLessThan(native.window.setSize.mock.invocationCallOrder[0]);
  });

  it('recovers delayed native resize events without reentering after exit', async () => {
    const platform = await import('../src/lib/platform');
    await platform.enterMiniWindow();
    const cleanup = await platform.watchMiniWindow();
    const resized = native.window.onResized.mock.calls[0][0];
    await native.window.setSize({ width: 1120, height: 760 });
    resized({ payload: { width: 1120, height: 760 } });
    await vi.waitFor(() => expect(native.window.current().size).toEqual({ width: 320, height: 176 }));
    const exiting = platform.exitMiniWindow(false);
    resized({ payload: { width: 920, height: 680 } });
    await exiting;
    await Promise.resolve(); await Promise.resolve();
    expect(platform.getInitialMiniMode()).toBe(false);
    expect(native.window.current()).toMatchObject(native.window.original);
    cleanup();
    resized({ payload: { width: 1120, height: 760 } });
    expect(platform.getInitialMiniMode()).toBe(false);
  });

  it('tolerates fractional DPI pixel rounding without a resize feedback loop', async () => {
    const platform = await import('../src/lib/platform');
    await platform.enterMiniWindow('classic');
    native.window.scaleFactor.mockResolvedValue(1.3333);
    const cleanup = await platform.watchMiniWindow();
    native.window.setSize.mockClear();
    native.window.onResized.mock.calls[0][0]({ payload: { width: 373, height: 96 } });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(native.window.setSize).not.toHaveBeenCalled();
    cleanup();
  });

  it('skips mini geometry recovery while minimized', async () => {
    const platform = await import('../src/lib/platform');
    await platform.enterMiniWindow('classic');
    const cleanup = await platform.watchMiniWindow();
    native.window.isMinimized.mockResolvedValue(true);
    native.window.setSize.mockClear();
    native.window.onResized.mock.calls[0][0]({ payload: { width: 0, height: 0 } });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(native.window.setSize).not.toHaveBeenCalled();
    cleanup();
  });

  it('ignores minimized and undersized bounds in trackWindowPlacement', async () => {
    const memory = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value) });
    const moved: (() => void)[] = [];
    native.window.onMoved = vi.fn(async (handler: () => void) => { moved.push(handler); return vi.fn(); });
    const settle = async () => { moved.forEach(handler => handler()); await new Promise(resolve => setTimeout(resolve, 0)); };
    const platform = await import('../src/lib/platform');
    const cleanup = await platform.trackWindowPlacement();
    await native.window.setPosition({ x: 400, y: 150 });
    await native.window.setSize({ width: 330, height: 640 });
    await settle();
    const savedBefore = memory.get('molliplog:window-placement:v1');
    expect(savedBefore).toBeTruthy();

    // Windows minimize reports (-32000, -32000, 0x0).
    native.window.isMinimized.mockResolvedValue(true);
    await native.window.setPosition({ x: -32000, y: -32000 });
    await native.window.setSize({ width: 0, height: 0 });
    await settle();
    expect(memory.get('molliplog:window-placement:v1')).toBe(savedBefore);

    // Non-minimized undersized transient bounds below MIN_NORMAL are also ignored.
    native.window.isMinimized.mockResolvedValue(false);
    await native.window.setPosition({ x: 10, y: 10 });
    await native.window.setSize({ width: 200, height: 400 });
    await settle();
    expect(memory.get('molliplog:window-placement:v1')).toBe(savedBefore);
    cleanup();
  });

  it('clamps restored normal bounds to available monitors when a secondary monitor is gone', async () => {
    native.monitors = [{ name: 'primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 }, workArea: { position: { x: 0, y: 0 }, size: { width: 1920, height: 1040 } } }] as Monitor[];
    await native.window.setPosition({ x: 2600, y: 200 });
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    expect(await enterMiniWindow()).toBe(true);
    expect(await exitMiniWindow(false)).toBe(true);
    expect(native.window.current().position).toEqual({ x: 1560, y: 200 });
  });

  it('still completes exitMiniWindow when sessionStorage throws after restore', async () => {
    const memory = new Map<string, string>();
    let blockWrites = false;
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => { if (blockWrites) throw new Error('quota'); memory.set(key, value); },
    });
    const { enterMiniWindow, exitMiniWindow, getInitialMiniMode } = await import('../src/lib/platform');
    expect(await enterMiniWindow()).toBe(true);
    blockWrites = true;
    expect(await exitMiniWindow(false)).toBe(true);
    expect(getInitialMiniMode()).toBe(false);
    expect(native.window.current()).toMatchObject({ ...native.window.original, resizable: true });
  });

  it('remembers mini position and clamps it to a monitor work area', async () => {
    native.monitors = [{ name: 'monitor', scaleFactor: 2, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 }, workArea: { position: { x: 0, y: 0 }, size: { width: 1920, height: 1040 } } }] as Monitor[];
    const { enterMiniWindow, exitMiniWindow } = await import('../src/lib/platform');
    await enterMiniWindow();
    await native.window.setPosition({ x: 1800, y: 1000 });
    await exitMiniWindow(false);
    await enterMiniWindow();
    expect(native.window.current().position).toEqual({ x: 1280, y: 688 });
  });

  it('reopens the normal window and mini mode where they were before quitting', async () => {
    const memory = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value) });
    native.monitors = [{ name: 'monitor', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 }, workArea: { position: { x: 0, y: 0 }, size: { width: 1920, height: 1040 } } }] as Monitor[];
    const moved: (() => void)[] = [];
    native.window.onMoved = vi.fn(async (handler: () => void) => { moved.push(handler); return vi.fn(); });
    const settle = async () => { moved.forEach(handler => handler()); await new Promise(resolve => setTimeout(resolve, 0)); };
    let platform = await import('../src/lib/platform');
    await platform.trackWindowPlacement();
    await native.window.setPosition({ x: 900, y: 200 });
    await native.window.setSize({ width: 330, height: 700 });
    await settle();
    await platform.enterMiniWindow();
    await native.window.setPosition({ x: 1500, y: 800 });
    await settle();
    await platform.exitMiniWindow(false);
    await settle();

    // Quit: session storage is gone, the window opens centered at its default size.
    vi.resetModules();
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {} });
    native.window = fakeWindow();
    platform = await import('../src/lib/platform');
    expect(await platform.restoreWindowPlacement()).toBe(true);
    expect(native.window.current()).toMatchObject({ position: { x: 900, y: 200 }, size: { width: 330, height: 700 } });
    await platform.enterMiniWindow();
    expect(native.window.current().position).toEqual({ x: 1500, y: 800 });
  });

  it('clamps a scaled mini window against the taskbar to whole physical pixels', async () => {
    // 95% companion is 304 × 167.2 logical: 334.4 physical pixels tall at 200%.
    native.monitors = [{ name: 'monitor', scaleFactor: 2, position: { x: 0, y: 0 }, size: { width: 3840, height: 2160 }, workArea: { position: { x: 0, y: 0 }, size: { width: 3840, height: 2064 } } }] as Monitor[];
    native.window.setPosition.mockImplementation(async (value: { x: number; y: number }) => {
      if (!Number.isInteger(value.x) || !Number.isInteger(value.y)) throw new Error(`invalid type: floating point ${value.y}, expected i32`);
    });
    const { enterMiniWindow, exitMiniWindow, clampMiniPosition } = await import('../src/lib/platform');
    expect(await enterMiniWindow('companion', 95)).toBe(true);
    const clamped = clampMiniPosition({ x: 400, y: 1752 }, native.monitors);
    expect(clamped).toEqual({ x: 400, y: 1729 });
    expect(await exitMiniWindow(false)).toBe(true);
    expect(await enterMiniWindow('companion', 95)).toBe(true);
  });

  it('does not shrink the window when recovery storage is unavailable', async () => {
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => { throw new Error('denied'); } });
    expect(await (await import('../src/lib/platform')).enterMiniWindow()).toBe(false);
    expect(native.window.current()).toMatchObject(native.window.original);
  });
});

describe('unified close handling', () => {
  it('holds the mutation guard through native destruction and releases it on failure', async () => {
    const platform = await import('../src/lib/platform');
    let complete: (() => void) | undefined;
    native.window.destroy.mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve; }));
    const finish = vi.fn();
    await platform.installCloseHandler(async () => true, () => false, finish);
    const closing = platform.requestAppClose();
    await vi.waitFor(() => expect(native.window.destroy).toHaveBeenCalledOnce());
    expect(finish).not.toHaveBeenCalled();
    complete!();
    expect(await closing).toBe(true);
    expect(finish).toHaveBeenCalledOnce();
    native.window.destroy.mockRejectedValueOnce(new Error('window refused'));
    expect(await platform.requestAppClose()).toBe(false);
    expect(finish).toHaveBeenCalledTimes(2);
  });

  it('releases the close guard when saving fails and the user cancels, or the window hides to tray', async () => {
    const platform = await import('../src/lib/platform');
    const finish = vi.fn();
    await platform.installCloseHandler(async () => false, () => false, finish);
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    expect(await platform.requestAppClose()).toBe(false);
    expect(finish).toHaveBeenCalledOnce();
    await platform.installCloseHandler(async () => true, () => true, finish);
    expect(await platform.requestAppClose()).toBe(true);
    expect(native.window.hide).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledTimes(2);
  });

  it('awaits saving before destroying the window', async () => {
    const platform = await import('../src/lib/platform');
    const flush = vi.fn(async () => true);
    await platform.installCloseHandler(flush);
    expect(await platform.requestAppClose()).toBe(true);
    expect(flush).toHaveBeenCalledOnce();
    expect(window.confirm).not.toHaveBeenCalled();
    expect(native.window.destroy).toHaveBeenCalledOnce();
  });

  it('allows cancel or explicit exit after a save failure', async () => {
    const platform = await import('../src/lib/platform');
    await platform.installCloseHandler(async () => false);
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    expect(await platform.requestAppClose()).toBe(false);
    expect(native.window.destroy).not.toHaveBeenCalled();
    expect(await platform.requestAppClose()).toBe(true);
    expect(native.window.destroy).toHaveBeenCalledOnce();
  });

  it('intercepts native close and supports tray hiding or deliberate quit', async () => {
    const platform = await import('../src/lib/platform');
    const cleanup = await platform.installCloseHandler(() => true, () => true);
    const preventDefault = vi.fn();
    native.window.onCloseRequested.mock.calls[0][0]({ preventDefault });
    await platform.requestAppClose();
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(native.window.hide).toHaveBeenCalledOnce();
    expect(native.window.destroy).not.toHaveBeenCalled();
    await platform.requestAppClose(true);
    expect(native.window.destroy).toHaveBeenCalledOnce();
    cleanup();
  });

  it('escalates an in-flight hide-to-tray close into a real exit when forceExit arrives', async () => {
    const platform = await import('../src/lib/platform');
    let finishFlush!: (saved: boolean) => void;
    await platform.installCloseHandler(() => new Promise<boolean>(resolve => { finishFlush = resolve; }), () => true);
    const hiding = platform.requestAppClose(false);
    const quitting = platform.requestAppClose(true);
    expect(quitting).toBe(hiding);
    finishFlush(true);
    expect(await quitting).toBe(true);
    expect(native.window.hide).not.toHaveBeenCalled();
    expect(native.window.destroy).toHaveBeenCalledOnce();
  });

  it('preserves on-screen position on mini exit while clamping off-screen unplugged-monitor coordinates', async () => {
    native.monitors = [{ workArea: { position: { x: 0, y: 0 }, size: { width: 1280, height: 720 } }, scaleFactor: 1 } as unknown as Monitor];
    native.window.innerSize.mockResolvedValue({ width: 340, height: 660 });
    native.window.outerPosition.mockResolvedValue({ x: 120, y: 90 });
    const platform = await import('../src/lib/platform');
    expect(await platform.enterMiniWindow()).toBe(true);
    expect(await platform.exitMiniWindow(false)).toBe(true);
    expect(native.window.current().position).toEqual({ x: 120, y: 90 });

    native.window.outerPosition.mockResolvedValue({ x: 3000, y: 200 });
    expect(await platform.enterMiniWindow()).toBe(true);
    expect(await platform.exitMiniWindow(false)).toBe(true);
    expect(native.window.current().position).toEqual({ x: 940, y: 60 });
  });

  it('closes cleanly during boot before a close policy is registered without prompting', async () => {
    const platform = await import('../src/lib/platform');
    expect(await platform.requestAppClose()).toBe(true);
    expect(window.confirm).not.toHaveBeenCalled();
    expect(native.window.destroy).toHaveBeenCalledOnce();
  });
});

it('sets distinct taskbar progress states for running, paused, and idle timers', async () => {
  const { updateTaskbarProgress } = await import('../src/lib/platform');
  await updateTaskbarProgress(42, true);
  expect(native.window.setProgressBar).toHaveBeenLastCalledWith({ status: 'normal', progress: 42 });
  await updateTaskbarProgress(42, false);
  expect(native.window.setProgressBar).toHaveBeenLastCalledWith({ status: 'paused', progress: 42 });
  await updateTaskbarProgress(null, false);
  expect(native.window.setProgressBar).toHaveBeenLastCalledWith({ status: 'none' });
  await updateTaskbarProgress(140, true);
  expect(native.window.setProgressBar).toHaveBeenLastCalledWith({ status: 'normal', progress: 100 });
  await updateTaskbarProgress(-10, true);
  expect(native.window.setProgressBar).toHaveBeenLastCalledWith({ status: 'normal', progress: 0 });
});
