import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => vi.resetModules());
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function makeOscMock() {
  const osc = {
    type: 'sine',
    frequency: { value: 0 },
    onended: null as (() => void) | null,
    connect: vi.fn((target: unknown) => target),
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
  const gain = {
    gain: {
      setValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
    },
    connect: vi.fn((target: unknown) => target),
    disconnect: vi.fn(),
  };
  return { osc, gain };
}

describe('optional audio', () => {
  it('does not throw when AudioContext construction fails', async () => {
    vi.stubGlobal('window', { AudioContext: class { constructor() { throw new Error('no device'); } } });
    const { unlockAudio, chime, playBuiltinCue, stopChime } = await import('../src/lib/sound');
    expect(() => unlockAudio()).not.toThrow();
    expect(() => chime()).not.toThrow();
    expect(() => playBuiltinCue('start', 0.8)).not.toThrow();
    expect(() => stopChime()).not.toThrow();
    await Promise.resolve();
  });

  it('handles rejected and synchronous resume errors without unhandled rejections', async () => {
    const resume = vi.fn().mockRejectedValueOnce(new Error('denied')).mockImplementation(() => { throw new Error('closed'); });
    vi.stubGlobal('window', { AudioContext: class { state = 'suspended'; resume = resume; } });
    const { unlockAudio, chime } = await import('../src/lib/sound');
    unlockAudio();
    chime();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // unlockAudio resumes both chime and ambient contexts; chime attempts resume again.
    expect(resume).toHaveBeenCalledTimes(3);
  });

  it('schedules the chime only after resume completes', async () => {
    let release!: () => void;
    const createOscillator = vi.fn(() => { throw new Error('node unavailable'); });
    class Context {
      state = 'suspended';
      currentTime = 0;
      createOscillator = createOscillator;
      resume = () => new Promise<void>((resolve) => { release = () => { this.state = 'running'; resolve(); }; });
    }
    vi.stubGlobal('window', { AudioContext: Context });
    const { chime } = await import('../src/lib/sound');
    chime();
    expect(createOscillator).not.toHaveBeenCalled();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(createOscillator).toHaveBeenCalledTimes(1);
  });

  it('suspends unlocked chime and ambient contexts while idle and resumes for a later user action', async () => {
    vi.useFakeTimers();
    const contexts: { suspend: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn>; state: string }[] = [];
    class Context {
      state = 'suspended';
      suspendSpy = vi.fn();
      resumeSpy = vi.fn();
      constructor() {
        contexts.push({ suspend: this.suspendSpy, resume: this.resumeSpy, state: this.state });
      }
      suspend = async () => { this.suspendSpy(); this.state = 'suspended'; };
      resume = async () => { this.resumeSpy(); this.state = 'running'; };
    }
    vi.stubGlobal('window', { AudioContext: Context });
    const { unlockAudio } = await import('../src/lib/sound');
    unlockAudio();
    expect(contexts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2999);
    expect(contexts[0].suspend).not.toHaveBeenCalled();
    expect(contexts[1].suspend).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(contexts[0].suspend).toHaveBeenCalledOnce();
    expect(contexts[1].suspend).toHaveBeenCalledOnce();
    unlockAudio();
    await Promise.resolve();
    expect(contexts[0].resume).toHaveBeenCalledTimes(2);
    expect(contexts[1].resume).toHaveBeenCalledTimes(2);
    vi.clearAllTimers();
  });

  it('does not let an earlier unlockAudio idle timer suspend an active chime, and stopChime halts oscillators', async () => {
    vi.useFakeTimers();
    const oscs: ReturnType<typeof makeOscMock>[] = [];
    const suspends: ReturnType<typeof vi.fn>[] = [];
    let releaseResume!: () => void;
    let first = true;
    class Context {
      state = 'suspended';
      currentTime = 1;
      destination = {};
      suspendSpy = vi.fn();
      constructor() {
        suspends.push(this.suspendSpy);
      }
      createOscillator = () => {
        const pair = makeOscMock();
        oscs.push(pair);
        return pair.osc;
      };
      createGain = () => oscs[oscs.length - 1].gain;
      resume = () => {
        if (first) {
          first = false;
          return new Promise<void>((resolve) => {
            releaseResume = () => { this.state = 'running'; resolve(); };
          });
        }
        this.state = 'running';
        return Promise.resolve();
      };
      suspend = async () => { this.suspendSpy(); this.state = 'suspended'; };
    }
    vi.stubGlobal('window', { AudioContext: Context });
    const { unlockAudio, playBuiltinCue, stopChime } = await import('../src/lib/sound');
    unlockAudio();
    playBuiltinCue('start', 0.8);
    releaseResume();
    await Promise.resolve();
    await Promise.resolve();
    expect(oscs).toHaveLength(2);
    // Chime context (index 0) is still active -> unlockAudio idle timer must not suspend it.
    await vi.advanceTimersByTimeAsync(3100);
    expect(suspends[0]).not.toHaveBeenCalled();

    stopChime();
    expect(oscs[0].osc.stop).toHaveBeenCalledTimes(2);
    expect(oscs[0].osc.stop).toHaveBeenLastCalledWith();
    expect(oscs[1].osc.stop).toHaveBeenCalledTimes(2);
    expect(oscs[1].osc.stop).toHaveBeenLastCalledWith();
    expect(suspends[0]).toHaveBeenCalledOnce();

    // Non-finite or zero volume and focusLoop are ignored cleanly.
    playBuiltinCue('focusLoop', 1);
    playBuiltinCue('lap', Number.NaN);
    playBuiltinCue('lap', 0);
    await Promise.resolve();
    expect(oscs).toHaveLength(2);
    vi.clearAllTimers();
  });
});
