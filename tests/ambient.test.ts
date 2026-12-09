import { afterEach, expect, test, vi } from 'vitest';
import { createAmbientAudio, noiseSamples } from '../src/lib/ambient';

afterEach(() => { vi.useRealTimers(); });

function randomSource() {
  let seed = 123456789;
  return () => { seed = (1664525 * seed + 1013904223) >>> 0; return seed / 4294967296; };
}

function fakeAudio() {
  let state: AudioContextState = 'suspended';
  const sources: { stop: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn>; loop: boolean; buffer: AudioBuffer | null }[] = [];
  const params: { setTargetAtTime: ReturnType<typeof vi.fn> }[] = [];
  const node = () => ({ connect: vi.fn((target: unknown) => target), disconnect: vi.fn() });
  const parameter = () => ({ value: 0, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() });
  const fake = {
    get state() { return state; },
    sampleRate: 1200,
    currentTime: 10,
    destination: {},
    createBuffer: vi.fn((_channels: number, length: number) => { const data = new Float32Array(length); return { length, getChannelData: () => data }; }),
    createBufferSource: vi.fn(() => { const source = { ...node(), stop: vi.fn(), start: vi.fn(), loop: false, buffer: null }; sources.push(source); return source; }),
    createBiquadFilter: vi.fn(() => ({ ...node(), type: 'lowpass', frequency: parameter(), Q: parameter() })),
    createGain: vi.fn(() => { const gain = parameter(); params.push(gain); return { ...node(), gain }; }),
    resume: vi.fn(async () => { state = 'running'; }),
    suspend: vi.fn(async () => { state = 'suspended'; }),
    close: vi.fn(async () => { state = 'closed'; }),
  };
  return { fake, context: fake as unknown as AudioContext, sources, params, setState: (next: AudioContextState) => { state = next; } };
}

test.each(['rain', 'pink', 'fire'] as const)('%s sound is synthesized as nonempty bounded audio with a smooth loop seam', (mode) => {
  const samples = noiseSamples(mode, 8192, randomSource());
  expect(samples).toHaveLength(8192);
  expect(samples.every((value) => Number.isFinite(value) && Math.abs(value) <= 1)).toBe(true);
  expect(samples.reduce((sum, value) => sum + value * value, 0)).toBeGreaterThan(1);
  expect(Math.abs(samples[0])).toBe(0);
  expect(Math.abs(samples[samples.length - 1])).toBe(0);
});

test('pink noise has less high-frequency variation than unfiltered rainfall noise', () => {
  const variation = (samples: Float32Array) => {
    let changes = 0;
    let energy = 0;
    for (let i = 256; i < samples.length - 256; i++) { changes += (samples[i] - samples[i - 1]) ** 2; energy += samples[i] ** 2; }
    return changes / energy;
  };
  expect(variation(noiseSamples('pink', 16_384, randomSource()))).toBeLessThan(variation(noiseSamples('rain', 16_384, randomSource())));
});

test('no audio context is created outside focus or with sound turned off', async () => {
  const factory = vi.fn(() => null);
  const audio = createAmbientAudio(factory);
  expect(await audio.run('rain', 0.5, false)).toBe(false);
  expect(await audio.run('off', 0.5, true)).toBe(false);
  expect(factory).not.toHaveBeenCalled();
});

test('volume changes reuse one looping source and mode changes release the previous source', async () => {
  const { fake, context, sources, params } = fakeAudio();
  const audio = createAmbientAudio(() => context);
  expect(await audio.run('rain', 0.5, true)).toBe(true);
  expect(sources[0].loop).toBe(true);
  expect(sources[0].start).toHaveBeenCalledOnce();
  await audio.run('rain', 5, true);
  expect(sources).toHaveLength(1);
  expect(params[0].setTargetAtTime).toHaveBeenLastCalledWith(0.35, 10, 0.03);
  await audio.run('pink', 0.25, true);
  expect(sources).toHaveLength(2);
  expect(sources[0].stop).toHaveBeenCalledOnce();
  expect(sources[0].disconnect).toHaveBeenCalledOnce();
  await audio.dispose();
  expect(fake.close).toHaveBeenCalledOnce();
  expect(sources[1].stop).toHaveBeenCalledOnce();
});

test('leaving focus fades out, releases nodes, and suspends the context', async () => {
  vi.useFakeTimers();
  const { fake, context, sources, params } = fakeAudio();
  const audio = createAmbientAudio(() => context);
  await audio.run('fire', 0.5, true);
  expect(await audio.run('fire', 0.5, false)).toBe(false);
  expect(params[0].setTargetAtTime).toHaveBeenLastCalledWith(0, 10, 0.02);
  await vi.advanceTimersByTimeAsync(100);
  expect(sources[0].stop).toHaveBeenCalledOnce();
  expect(fake.suspend).toHaveBeenCalledOnce();
  await audio.dispose();
});

test('rapid focus resume cancels an old stop instead of silencing the new run', async () => {
  vi.useFakeTimers();
  const { fake, context, sources } = fakeAudio();
  const audio = createAmbientAudio(() => context);
  await audio.run('pink', 0.5, true);
  audio.stop();
  await audio.run('pink', 0.5, true);
  await vi.advanceTimersByTimeAsync(200);
  expect(sources).toHaveLength(1);
  expect(fake.suspend).not.toHaveBeenCalled();
  await audio.dispose();
});

test('a delayed autoplay resume cannot restart sound after focus ends', async () => {
  vi.useFakeTimers();
  const { fake, context, setState } = fakeAudio();
  let release = () => {};
  fake.resume.mockImplementation(() => new Promise<void>((resolve) => { release = () => { setState('running'); resolve(); }; }));
  const audio = createAmbientAudio(() => context);
  const pending = audio.run('rain', 0.5, true);
  audio.stop();
  release();
  expect(await pending).toBe(false);
  expect(fake.suspend).toHaveBeenCalled();
  await audio.dispose();
});

test('unavailable or blocked audio does not throw into timer actions', async () => {
  expect(await createAmbientAudio(() => { throw new Error('device missing'); }).run('rain', 0.5, true)).toBe(false);
  const { fake, context } = fakeAudio();
  fake.resume.mockRejectedValue(new Error('autoplay blocked'));
  const audio = createAmbientAudio(() => context);
  expect(await audio.run('rain', 0.5, true)).toBe(false);
  await audio.dispose();
});

test('unlock resumes the ambient context on first gesture and suspends only when still idle', async () => {
  vi.useFakeTimers();
  const { fake, context } = fakeAudio();
  const audio = createAmbientAudio(() => context);
  audio.unlock();
  await Promise.resolve();
  expect(fake.resume).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(2999);
  expect(fake.suspend).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fake.suspend).toHaveBeenCalledOnce();
  await audio.dispose();
});

test('unlock idle timer never suspends an ambient loop started before the 3s timeout', async () => {
  vi.useFakeTimers();
  const { fake, context } = fakeAudio();
  const audio = createAmbientAudio(() => context);
  audio.unlock();
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(1000);
  expect(await audio.run('rain', 0.5, true)).toBe(true);
  await vi.advanceTimersByTimeAsync(5000);
  expect(fake.suspend).not.toHaveBeenCalled();
  await audio.dispose();
});

test('unlock swallows device errors without throwing', () => {
  const audio = createAmbientAudio(() => { throw new Error('no audio device'); });
  expect(() => audio.unlock()).not.toThrow();
});
