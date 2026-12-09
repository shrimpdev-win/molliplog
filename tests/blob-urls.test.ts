import { afterEach, expect, test, vi } from 'vitest';
import { acquireBlobUrl, decodeBlobUrl, releaseBlobUrl } from '../src/lib/blobUrls';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

test('every preview of one picture shares one object URL and one decode', async () => {
  vi.useFakeTimers();
  const create = vi.spyOn(URL, 'createObjectURL');
  const blob = new Blob(['one'], { type: 'image/png' });
  const urls = Array.from({ length: 12 }, () => acquireBlobUrl(blob));
  expect(new Set(urls).size).toBe(1);
  expect(create).toHaveBeenCalledTimes(1);
  const decode = vi.fn(async () => {});
  await Promise.all([decodeBlobUrl(blob, decode), decodeBlobUrl(blob, decode), decodeBlobUrl(blob, decode)]);
  expect(decode).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledWith(urls[0]);
  for (let index = 0; index < 12; index += 1) releaseBlobUrl(blob);
  vi.advanceTimersByTime(2000);
});

test('the URL outlives a quick remount and is revoked shortly after the last preview leaves', () => {
  vi.useFakeTimers();
  const revoke = vi.spyOn(URL, 'revokeObjectURL');
  const blob = new Blob(['two'], { type: 'image/png' });
  const first = acquireBlobUrl(blob), second = acquireBlobUrl(blob);
  releaseBlobUrl(blob);
  vi.advanceTimersByTime(5000);
  expect(revoke).not.toHaveBeenCalled();
  releaseBlobUrl(blob);
  // Switching moods asks for the same picture again within the grace period.
  vi.advanceTimersByTime(1000);
  expect(acquireBlobUrl(blob)).toBe(first);
  releaseBlobUrl(blob);
  vi.advanceTimersByTime(1999);
  expect(revoke).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(revoke).toHaveBeenCalledExactlyOnceWith(second);
  expect(acquireBlobUrl(blob)).not.toBe(first);
  releaseBlobUrl(blob);
  // Releasing something never acquired is harmless.
  releaseBlobUrl(new Blob(['never']));
  return expect(decodeBlobUrl(new Blob(['never']), async () => {})).rejects.toThrow('그림 주소');
});

test('extra releases do not corrupt refcount and transient decode failures can retry', async () => {
  vi.useFakeTimers();
  const revoke = vi.spyOn(URL, 'revokeObjectURL');
  const blob = new Blob(['three'], { type: 'image/png' });
  const url = acquireBlobUrl(blob);
  releaseBlobUrl(blob);
  // Duplicate releases while already at zero must not go negative or schedule duplicate revokes.
  releaseBlobUrl(blob);
  releaseBlobUrl(blob);
  expect(acquireBlobUrl(blob)).toBe(url);
  vi.advanceTimersByTime(5000);
  expect(revoke).not.toHaveBeenCalled();

  const decode = vi.fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error('transient'))
    .mockResolvedValueOnce(undefined);
  await expect(decodeBlobUrl(blob, decode)).rejects.toThrow('transient');
  await expect(decodeBlobUrl(blob, decode)).resolves.toBeUndefined();
  await expect(decodeBlobUrl(blob, decode)).resolves.toBeUndefined();
  expect(decode).toHaveBeenCalledTimes(2);

  releaseBlobUrl(blob);
  vi.advanceTimersByTime(2000);
  expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
});
