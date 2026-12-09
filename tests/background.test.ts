import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  addBackgroundImage,
  BACKGROUND_DB_NAME,
  BACKGROUND_LIMITS,
  BACKGROUNDS,
  backgroundStorage,
  DEFAULT_BACKGROUND,
  loadBackgroundStore,
  normalizeBackground,
  normalizeBackgroundImageName,
  prepareBackground,
  prepareBackgroundAsset,
  removeBackgroundImage,
  resolveBackgroundPaint,
  saveBackgroundPrefs,
  type PreparedBackgroundAsset,
} from '../src/lib/background';
import { contrast } from '../src/lib/theme';
import { createBackgroundController } from '../src/state/background';
import { resolveEffectiveDark } from '../src/components/WorkspaceBackground';

async function resetBackgroundDb(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(BACKGROUND_DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  await resetBackgroundDb();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('background preferences are bounded and reject unknown presets', () => {
  expect(normalizeBackground({ preset: 'url(https://example.org)', brightness: -10, opacity: 900 })).toEqual({ ...DEFAULT_BACKGROUND, preset: 'default', brightness: 50, opacity: 100 });
  expect(normalizeBackground({ brightness: NaN })).toEqual(DEFAULT_BACKGROUND);
});

test('existing background preferences gain gentle image defaults and reject invalid image settings', () => {
  expect(normalizeBackground({ preset: 'image', opacity: 50, imageStrength: 100 })).toMatchObject({ preset: 'image', opacity: 90, imageStrength: 100 });
  expect(normalizeBackground({ preset: 'image', brightness: 80, opacity: 90 })).toEqual({ ...DEFAULT_BACKGROUND, preset: 'image', brightness: 80, opacity: 90 });
  expect(normalizeBackground({ imageStrength: -5, imageFit: 'contain' })).toMatchObject({ imageStrength: 0, imageFit: 'contain' });
  expect(normalizeBackground({ imageStrength: 150 })).toMatchObject({ imageStrength: 100, imageFit: 'cover' });
});

test('artwork survives preset changes and is explicitly removed without touching records', async () => {
  const image = new Blob(['picture'], { type: 'image/webp' });
  await backgroundStorage({ prefs: { ...DEFAULT_BACKGROUND, preset: 'image' }, image });
  await backgroundStorage({ prefs: { ...DEFAULT_BACKGROUND, preset: 'dots' } });
  expect(await (await backgroundStorage()).image!.text()).toBe('picture');
  await backgroundStorage({ prefs: DEFAULT_BACKGROUND, image: null });
  expect(await backgroundStorage()).toEqual({ prefs: DEFAULT_BACKGROUND, image: undefined });
});

function pngHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function jpegHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ]);
  return bytes;
}

function webpVp8xHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(30);
  bytes.set(new TextEncoder().encode('RIFF'));
  bytes.set(new TextEncoder().encode('WEBP'), 8);
  bytes.set(new TextEncoder().encode('VP8X'), 12);
  const w = width - 1, h = height - 1;
  bytes[24] = w & 0xff; bytes[25] = (w >> 8) & 0xff; bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff; bytes[28] = (h >> 8) & 0xff; bytes[29] = (h >> 16) & 0xff;
  return bytes;
}

function makeAsset(name: string, payload = 'img-bytes', byteSize?: number): PreparedBackgroundAsset {
  const raw = byteSize ? new Uint8Array(byteSize) : new TextEncoder().encode(payload);
  const bytes = new Uint8Array(raw.byteLength);
  bytes.set(raw);
  const thumbRaw = new TextEncoder().encode(`thumb:${name}`);
  const thumbBytes = new Uint8Array(thumbRaw.byteLength);
  thumbBytes.set(thumbRaw);
  return {
    name,
    mime: 'image/webp',
    width: 1280,
    height: 720,
    bytes,
    thumbBytes,
    thumbMime: 'image/webp',
  };
}

test('prepareBackground rejects invalid magic bytes and oversized headers before createImageBitmap', async () => {
  const decode = vi.fn();
  vi.stubGlobal('createImageBitmap', decode);

  await expect(prepareBackground(new File(['<svg/>'], 'fake.svg', { type: 'image/svg+xml' }))).rejects.toThrow('PNG, JPG, WebP');
  await expect(prepareBackground(new File(['<svg/>'], 'fake.png', { type: 'image/png' }))).rejects.toThrow('이미지를 읽지 못했어요');
  await expect(prepareBackground(new File([pngHeader(9000, 100)], 'wide.png', { type: 'image/png' }))).rejects.toThrow('8,192px');
  await expect(prepareBackground(new File([pngHeader(6000, 6000)], 'dense.png', { type: 'image/png' }))).rejects.toThrow('3,200만');
  await expect(prepareBackground(new File([jpegHeader(9000, 100)], 'wide.jpg', { type: 'image/jpeg' }))).rejects.toThrow('8,192px');
  await expect(prepareBackground(new File([webpVp8xHeader(9000, 100)], 'wide.webp', { type: 'image/webp' }))).rejects.toThrow('8,192px');
  expect(decode).not.toHaveBeenCalled();

  const close = vi.fn();
  decode.mockResolvedValueOnce({ width: 100, height: 100, close });
  const encoded = new Blob(['webp'], { type: 'image/webp' });
  vi.stubGlobal('document', {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: vi.fn() }),
      toBlob: (cb: (blob: Blob | null) => void) => cb(encoded),
    }),
  });
  expect(await prepareBackground(new File([jpegHeader(100, 100)], 'ok.jpg', { type: 'image/jpeg' }))).toBe(encoded);
  expect(decode).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

test('prepareBackgroundAsset generates full + thumbnail assets, falls back to JPEG on silent PNG fallback, and normalizes names', async () => {
  expect(normalizeBackgroundImageName('C:\\photos\\my-sunset-wallpaper.png')).toBe('my-sunset-wallpaper');
  expect(normalizeBackgroundImageName(`${'가'.repeat(50)}.webp`).length).toBe(40);

  const close = vi.fn();
  const decode = vi.fn().mockResolvedValueOnce({ width: 4000, height: 2000, close });
  vi.stubGlobal('createImageBitmap', decode);

  const sizes: Array<{ w: number; h: number; mime: string }> = [];
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
        toBlob: (cb: (blob: Blob | null) => void, mime = 'image/png') => {
          sizes.push({ w: canvas.width, h: canvas.height, mime });
          if (mime === 'image/webp') {
            // Simulate WebView silently falling back to a larger PNG.
            cb(new Blob([new Uint8Array(64)], { type: 'image/png' }));
            return;
          }
          cb(new Blob([new Uint8Array(16)], { type: 'image/jpeg' }));
        },
      };
      return canvas;
    },
  });

  const asset = await prepareBackgroundAsset(new File([jpegHeader(4000, 2000)], 'wide-shot.jpg', { type: 'image/jpeg' }));
  expect(asset.name).toBe('wide-shot');
  expect(asset.width).toBe(2560);
  expect(asset.height).toBe(1280);
  expect(asset.mime).toBe('image/jpeg');
  expect(asset.thumbMime).toBe('image/jpeg');
  expect(asset.bytes.byteLength).toBe(16);
  expect(asset.thumbBytes.byteLength).toBe(16);
  expect(sizes.some(item => item.w === 320 && item.h === 160)).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});

test('resolveBackgroundPaint branches between light and dark presets and preserves readable contrast across all presets', () => {
  expect(resolveBackgroundPaint('peach', false)).toBe('linear-gradient(135deg, #ffe2d7, #fff4de 55%, #f6dce8)');
  expect(resolveBackgroundPaint('peach', true)).toBe('linear-gradient(135deg, #3a2320, #2c211e 55%, #37232c)');
  expect(resolveBackgroundPaint('forest', false)).toBe('linear-gradient(140deg, #c6e3dc, #edf4dc 55%, #cee5ee)');
  expect(resolveBackgroundPaint('forest', true)).toBe('linear-gradient(140deg, #1b2e2a, #212a22 55%, #1c2a33)');
  expect(resolveBackgroundPaint('lavender', false)).toBe('linear-gradient(135deg, #dcd5f3, #f5e6ef 55%, #d5e5fa)');
  expect(resolveBackgroundPaint('lavender', true)).toBe('linear-gradient(135deg, #27223a, #2f2331 55%, #1f283b)');
  expect(resolveBackgroundPaint('unknown', true)).toBe('var(--bg)');

  for (const id of ['ocean', 'sunset', 'aurora', 'paper', 'accentGlow', 'nightsky']) {
    expect(BACKGROUNDS.some(item => item.id === id), id).toBe(true);
    expect(resolveBackgroundPaint(id, false), id).not.toBe(resolveBackgroundPaint(id, true));
  }
  expect(resolveBackgroundPaint('dots', false)).toContain('color-mix(in srgb, var(--ink) 12%, transparent)');
  expect(resolveBackgroundPaint('grid', true)).toContain('color-mix(in srgb, var(--ink) 12%, transparent)');

  expect(resolveEffectiveDark(false, '#FFFFFF')).toBe(true);
  expect(resolveEffectiveDark(true, '#20242C')).toBe(false);
  expect(resolveEffectiveDark(true, '')).toBe(true);

  const lightInk = '#4a3530';
  const darkInk = '#f6ece7';
  const darkSub = '#c9b8b0';
  const hexPattern = /#[0-9a-f]{6}\b/gi;

  for (const preset of BACKGROUNDS) {
    const lightStops = resolveBackgroundPaint(preset.id, false).match(hexPattern) ?? [];
    for (const stop of lightStops) {
      expect(contrast(lightInk, stop), `light ${preset.id} ${stop}`).toBeGreaterThanOrEqual(4.5);
    }
    const darkStops = resolveBackgroundPaint(preset.id, true).match(hexPattern) ?? [];
    for (const stop of darkStops) {
      expect(contrast(darkInk, stop), `dark ink ${preset.id} ${stop}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(darkSub, stop), `dark sub ${preset.id} ${stop}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('IndexedDB v1 single-image store migrates idempotently to v2 multi-image gallery', async () => {
  const legacyPayload = pngHeader(320, 200);
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(BACKGROUND_DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('appearance');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('appearance', 'readwrite');
      const store = tx.objectStore('appearance');
      store.put({ ...DEFAULT_BACKGROUND, preset: 'image', brightness: 82 }, 'prefs');
      store.put(new Blob([legacyPayload], { type: 'image/png' }), 'image');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });

  const first = await loadBackgroundStore();
  expect(first.gallery).toHaveLength(1);
  expect(first.prefs.preset).toBe('image');
  expect(first.prefs.brightness).toBe(82);
  expect(first.prefs.activeImageId).toBe(first.gallery[0].id);
  expect(first.gallery[0].width).toBe(320);
  expect(first.gallery[0].height).toBe(200);
  expect(new Uint8Array(await first.activeImage!.arrayBuffer())).toEqual(legacyPayload);

  // Legacy 'appearance'/'image' key is deleted after migration.
  const legacyKey = await new Promise<unknown>((resolve, reject) => {
    const open = indexedDB.open(BACKGROUND_DB_NAME, 2);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('appearance', 'readonly');
      const req = tx.objectStore('appearance').get('image');
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
  expect(legacyKey).toBeUndefined();

  // Running loadBackgroundStore again is idempotent.
  const second = await loadBackgroundStore();
  expect(second.gallery).toHaveLength(1);
  expect(second.gallery[0].id).toBe(first.gallery[0].id);
});

test('multi-image gallery supports add, switch, remove, and enforces image count and total size limits', async () => {
  const first = await addBackgroundImage(makeAsset('first-photo', 'one'));
  const second = await addBackgroundImage(makeAsset('second-photo', 'two'));
  expect(second.gallery.map(item => item.name)).toEqual(['first-photo', 'second-photo']);
  expect(second.prefs.preset).toBe('image');
  expect(second.prefs.activeImageId).toBe(second.meta.id);
  expect(await second.activeImage!.text()).toBe('two');

  // Switch back to the first image and verify persistence.
  await saveBackgroundPrefs({ ...second.prefs, activeImageId: first.meta.id });
  const loaded = await loadBackgroundStore();
  expect(loaded.prefs.activeImageId).toBe(first.meta.id);
  expect(await loaded.activeImage!.text()).toBe('one');
  expect(Object.keys(loaded.thumbnails).sort()).toEqual([first.meta.id, second.meta.id].sort());

  // Removing the active image promotes the remaining image instead of losing image mode.
  const afterFirstRemove = await removeBackgroundImage(first.meta.id);
  expect(afterFirstRemove.gallery.map(item => item.id)).toEqual([second.meta.id]);
  expect(afterFirstRemove.prefs.preset).toBe('image');
  expect(afterFirstRemove.prefs.activeImageId).toBe(second.meta.id);
  expect(await afterFirstRemove.activeImage!.text()).toBe('two');

  // Removing the last image returns to default preset.
  const afterLastRemove = await removeBackgroundImage(second.meta.id);
  expect(afterLastRemove.gallery).toEqual([]);
  expect(afterLastRemove.prefs.preset).toBe('default');
  expect(afterLastRemove.activeImage).toBeUndefined();

  // Fill up to maxImages and verify the 13th image is rejected without corrupting existing items.
  for (let i = 0; i < BACKGROUND_LIMITS.maxImages; i += 1) {
    await addBackgroundImage(makeAsset(`img-${i}`, `payload-${i}`));
  }
  await expect(addBackgroundImage(makeAsset('overflow', 'extra'))).rejects.toThrow('12');
  expect((await loadBackgroundStore()).gallery).toHaveLength(BACKGROUND_LIMITS.maxImages);

  // Verify total byte limit (40MB) rejection.
  await resetBackgroundDb();
  await addBackgroundImage(makeAsset('big-1', '', 25 * 1024 * 1024));
  await expect(addBackgroundImage(makeAsset('big-2', '', 16 * 1024 * 1024))).rejects.toThrow('40MB');
  expect((await loadBackgroundStore()).gallery).toHaveLength(1);
});

test('controller blocks writes when initial load fails and recovers after reload', async () => {
  const savePrefs = vi.fn(saveBackgroundPrefs);
  const addImage = vi.fn(addBackgroundImage);
  const removeImage = vi.fn(removeBackgroundImage);
  let failLoad = true;
  const loadStore = vi.fn(async () => {
    if (failLoad) throw new Error('IDB unavailable');
    return loadBackgroundStore();
  });

  const controller = createBackgroundController({ loadStore, savePrefs, addImage, removeImage });
  controller.start();
  await vi.waitFor(() => expect(controller.getState().ready).toBe(true));

  expect(controller.getState().readable).toBe(false);
  expect(controller.getState().error).toContain('읽지 못했어요');

  await controller.change({ preset: 'forest' });
  await controller.selectImage('missing');
  await controller.removeImage('missing');
  await controller.reset();
  await controller.upload(new File(['x'], 'a.png', { type: 'image/png' }));
  expect(savePrefs).not.toHaveBeenCalled();
  expect(addImage).not.toHaveBeenCalled();
  expect(removeImage).not.toHaveBeenCalled();

  failLoad = false;
  await controller.reload();
  expect(controller.getState().readable).toBe(true);
  expect(controller.getState().error).toBe('');

  await controller.change({ preset: 'ocean' });
  expect(savePrefs).toHaveBeenCalledTimes(1);
  expect(controller.getState().prefs.preset).toBe('ocean');
  controller.dispose();
});

test('controller debounces slider writes, manages blob URL cache without leaks, syncs tabs, and supports partial multi-upload', async () => {
  let urlSeq = 0;
  const liveUrls = new Set<string>();
  const createObjectURL = vi.fn(() => {
    const id = `blob:mock-${++urlSeq}`;
    liveUrls.add(id);
    return id;
  });
  const revokeObjectURL = vi.fn((url: string) => {
    liveUrls.delete(url);
  });

  // In-memory BroadcastChannel bus between two tabs.
  const peers = new Set<{ onmessage: ((ev: MessageEvent) => void) | null }>();
  const createChannel = () => {
    const port = {
      onmessage: null as ((ev: MessageEvent) => void) | null,
      postMessage(data: unknown) {
        for (const peer of peers) {
          if (peer !== port) peer.onmessage?.({ data } as MessageEvent);
        }
      },
      close() {
        peers.delete(port);
      },
    };
    peers.add(port);
    return port as unknown as BroadcastChannel;
  };

  const savePrefs = vi.fn(saveBackgroundPrefs);
  const prepareAsset = vi.fn(async (file: File) => {
    if (file.name.includes('broken')) throw new Error('이미지를 읽지 못했어요.');
    return makeAsset(file.name.replace(/\.[^.]+$/, ''), file.name);
  });

  const tabA = createBackgroundController({
    savePrefs,
    prepareAsset,
    createObjectURL,
    revokeObjectURL,
    createChannel,
    debounceMs: 40,
  });
  const tabB = createBackgroundController({
    createObjectURL: () => `blob:tabB-${++urlSeq}`,
    revokeObjectURL: vi.fn(),
    createChannel,
  });

  tabA.start();
  tabB.start();
  await vi.waitFor(() => expect(tabA.getState().readable).toBe(true));
  await vi.waitFor(() => expect(tabB.getState().readable).toBe(true));

  // Partial success multi-file upload: 2 valid + 1 broken.
  await tabA.upload([
    new File(['a'], 'morning.png', { type: 'image/png' }),
    new File(['bad'], 'broken.png', { type: 'image/png' }),
    new File(['b'], 'evening.webp', { type: 'image/webp' }),
  ]);
  expect(tabA.getState().gallery.map(item => item.name)).toEqual(['morning', 'evening']);
  expect(tabA.getState().prefs.preset).toBe('image');
  expect(tabA.getState().activeImageId).toBe(tabA.getState().gallery[1].id);
  expect(tabA.getState().error).toContain('2장을 추가했지만 1장은 불러오지 못했어요');
  expect(tabA.getState().error).toContain('broken.png');

  // Tab B receives BroadcastChannel update and syncs the gallery.
  await vi.waitFor(() => expect(tabB.getState().gallery).toHaveLength(2));
  expect(tabB.getState().prefs.activeImageId).toBe(tabA.getState().activeImageId);

  // Slider edits are coalesced into one DB write and do NOT recreate active Blob URL.
  const urlBeforeSlide = tabA.getState().url;
  const createCountBeforeSlide = createObjectURL.mock.calls.length;
  const p1 = tabA.change({ brightness: 90 });
  const p2 = tabA.change({ brightness: 80 });
  const p3 = tabA.change({ brightness: 72 });
  expect(tabA.getState().prefs.brightness).toBe(72);
  expect(savePrefs).not.toHaveBeenCalled();
  await Promise.all([p1, p2, p3]);
  expect(savePrefs).toHaveBeenCalledTimes(1);
  expect(tabA.getState().url).toBe(urlBeforeSlide);
  expect(createObjectURL.mock.calls.length).toBe(createCountBeforeSlide);
  expect((await loadBackgroundStore()).prefs.brightness).toBe(72);

  // Pending slider change flushes when disposing before the debounce timer fires.
  const pendingFlush = tabA.change({ shade: 70 });
  expect(savePrefs).toHaveBeenCalledTimes(1);
  tabA.dispose();
  await pendingFlush;
  expect(savePrefs).toHaveBeenCalledTimes(2);
  expect((await loadBackgroundStore()).prefs.shade).toBe(70);

  // Unmount revokes every created Blob URL (zero leaks).
  tabB.dispose();
  expect(liveUrls.size).toBe(0);
});
