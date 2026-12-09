import { expect, it, vi } from 'vitest';
import { createCharacterIconUpdater, type CharacterIcon } from '../src/lib/characterIcon';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

it('a slowly decoded old character cannot replace the latest selection', async () => {
  const apply = vi.fn(async (_icon: CharacterIcon) => {}), report = vi.fn();
  const update = createCharacterIconUpdater(apply), slow = deferred<CharacterIcon>();
  const old = update(() => slow.promise, report);
  await update(async () => [2], report).done;
  slow.resolve([1]); await old.done;
  expect(apply.mock.calls).toEqual([[[2]]]);
  expect(report).toHaveBeenCalledExactlyOnceWith(null);
});

it('finishes an in-flight native update before restoring the default icon', async () => {
  const running = deferred<void>(), started = deferred<void>();
  const apply = vi.fn(async (icon: CharacterIcon) => { if (icon) { started.resolve(); await running.promise; } });
  const update = createCharacterIconUpdater(apply), report = vi.fn();
  const custom = update(async () => [1], report);
  await started.promise;
  const reset = update(async () => null, report);
  running.resolve(); await Promise.all([custom.done, reset.done]);
  expect(apply.mock.calls).toEqual([[[1]], [null]]);
  expect(report).toHaveBeenCalledExactlyOnceWith(null);
});

it('restores default on unreadable images, reports failures, and can retry', async () => {
  const apply = vi.fn(async (_icon: CharacterIcon) => {}), report = vi.fn();
  const update = createCharacterIconUpdater(apply);
  await update(async () => { throw new Error('decode'); }, report).done;
  expect(apply).toHaveBeenLastCalledWith(null);
  expect(report).toHaveBeenLastCalledWith(expect.stringContaining('기본 아이콘'));
  apply.mockRejectedValueOnce(new Error('native'));
  await update(async () => [1], report).done;
  expect(report).toHaveBeenLastCalledWith(expect.stringContaining('바꾸지 못했어요'));
  await update(async () => [2], report).done;
  expect(report).toHaveBeenLastCalledWith(null);
});

it('cancels pending work on unmount without writing or reporting', async () => {
  const apply = vi.fn(async (_icon: CharacterIcon) => {}), report = vi.fn(), slow = deferred<CharacterIcon>();
  const operation = createCharacterIconUpdater(apply)(() => slow.promise, report);
  operation.cancel(); slow.resolve([1]); await operation.done;
  expect(apply).not.toHaveBeenCalled(); expect(report).not.toHaveBeenCalled();
});
