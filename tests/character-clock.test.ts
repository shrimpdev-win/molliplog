import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CharacterClock } from '../src/lib/characterClock';
import { clipTimeline, timelineFrame, type CharacterImage } from '../src/state/character';

let documentEvents: EventTarget & { hidden: boolean };
let motion: EventTarget & { matches: boolean };
const stop: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  documentEvents = Object.assign(new EventTarget(), { hidden: false });
  motion = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('document', documentEvents);
  vi.stubGlobal('window', { matchMedia: () => motion });
  vi.stubGlobal('IntersectionObserver', undefined);
});
afterEach(() => { stop.splice(0).forEach((cleanup) => cleanup()); vi.unstubAllGlobals(); vi.useRealTimers(); });
const element = () => ({ dataset: {} }) as HTMLElement;

test('characters sleep until their next frame change and share one timer', () => {
  const clock = new CharacterClock();
  const first = vi.fn(() => 100), second = vi.fn(() => 250);
  const removeFirst = clock.subscribe(element(), first), removeSecond = clock.subscribe(element(), second);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(99);
  expect(first).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(first).toHaveBeenLastCalledWith(100, true);
  expect(second).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(150);
  // 200 for the first, 250 for the second: two wake-ups in 150ms, not nine display frames.
  expect(first).toHaveBeenCalledTimes(3);
  expect(second).toHaveBeenLastCalledWith(250, true);
  expect(vi.getTimerCount()).toBe(1);
  removeFirst(); expect(vi.getTimerCount()).toBe(1);
  removeSecond(); expect(vi.getTimerCount()).toBe(0);
});

test('an 8fps clip draws about eight times a second instead of once per display frame', () => {
  const image: CharacterImage = { id: 'walk', mime: 'image/png', width: 32, height: 8, bytes: 1, grid: { columns: 4, rows: 1 }, cells: [0, 1, 2, 3], sourceName: 'walk.png' };
  const timeline = clipTimeline({ imageId: 'walk', frames: [0, 1, 2, 3], fps: 8, loop: true }, image);
  const shown: number[] = [];
  const draw = vi.fn((elapsed: number, moving: boolean) => {
    const { cell, next } = timelineFrame(timeline, moving ? elapsed : 0);
    shown.push(cell);
    return moving && next !== null ? next : false;
  });
  const remove = new CharacterClock().subscribe(element(), draw);
  vi.advanceTimersByTime(1000);
  expect(draw.mock.calls.length).toBeGreaterThanOrEqual(8);
  expect(draw.mock.calls.length).toBeLessThanOrEqual(10);
  expect(shown.slice(0, 9)).toEqual([0, 1, 2, 3, 0, 1, 2, 3, 0]);
  remove();
});

test('document hiding, native tray hiding and reduced motion stop the timer and show the first pose', () => {
  const clock = new CharacterClock();
  const node = element();
  const draw = vi.fn((_elapsed: number, moving: boolean) => moving ? 100 : false as const);
  stop.push(clock.subscribe(node, draw));
  vi.advanceTimersByTime(100);
  documentEvents.hidden = true; documentEvents.dispatchEvent(new Event('visibilitychange'));
  expect(draw).toHaveBeenLastCalledWith(0, false); expect(vi.getTimerCount()).toBe(0);
  documentEvents.hidden = false; documentEvents.dispatchEvent(new Event('visibilitychange'));
  expect(draw).toHaveBeenLastCalledWith(0, true); expect(vi.getTimerCount()).toBe(1);
  clock.setNativeVisible(false);
  expect(node.dataset.motion).toBe('off'); expect(vi.getTimerCount()).toBe(0);
  clock.setNativeVisible(true);
  expect(node.dataset.motion).toBe('on');
  motion.matches = true; motion.dispatchEvent(new Event('change'));
  expect(draw).toHaveBeenLastCalledWith(0, false); expect(vi.getTimerCount()).toBe(0);
  motion.matches = false; motion.dispatchEvent(new Event('change'));
  expect(vi.getTimerCount()).toBe(1);
});

test('finished one-shot clips stop the timer without losing their last pose', () => {
  const clock = new CharacterClock();
  const draw = vi.fn((elapsed: number) => elapsed < 200 ? 100 : false as const);
  stop.push(clock.subscribe(element(), draw));
  vi.advanceTimersByTime(199); expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(1); expect(vi.getTimerCount()).toBe(0);
  expect(draw).toHaveBeenLastCalledWith(200, true);
  vi.advanceTimersByTime(10_000);
  expect(draw).toHaveBeenCalledTimes(3);
});

test('each wake-up passes the absolute elapsed time so frame boundaries do not drift', () => {
  const clock = new CharacterClock();
  const draw = vi.fn((elapsed: number) => 125 - elapsed % 125);
  stop.push(clock.subscribe(element(), draw));
  vi.advanceTimersByTime(130);
  expect(draw).toHaveBeenLastCalledWith(125, true);
  vi.advanceTimersByTime(125);
  expect(draw).toHaveBeenLastCalledWith(250, true);
});

test('offscreen characters are observed but do not keep a timer', () => {
  let observe: IntersectionObserverCallback | undefined;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { observe = callback; }
    observe() {} unobserve() {} disconnect() {}
  });
  const clock = new CharacterClock();
  const node = element();
  const draw = vi.fn((_elapsed: number, moving: boolean) => moving ? 100 : false as const);
  stop.push(clock.subscribe(node, draw));
  expect(vi.getTimerCount()).toBe(0);
  observe!([{ target: node, isIntersecting: true } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
  expect(vi.getTimerCount()).toBe(1);
  observe!([{ target: node, isIntersecting: false } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
  expect(vi.getTimerCount()).toBe(0); expect(draw).toHaveBeenLastCalledWith(0, false);
});
