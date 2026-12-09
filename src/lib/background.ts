import { tr, localized } from '../i18n';
import { uid } from './util';

export type BackgroundPreset = {
  readonly id: string;
  readonly name: string;
  readonly paint: string;
  readonly darkPaint?: string;
};

export const BACKGROUNDS: readonly BackgroundPreset[] = localized([
  { id: 'default', name: '기본', paint: 'var(--bg)' },
  {
    id: 'peach',
    name: '복숭아빛',
    paint: 'linear-gradient(135deg, #ffe2d7, #fff4de 55%, #f6dce8)',
    darkPaint: 'linear-gradient(135deg, #3a2320, #2c211e 55%, #37232c)',
  },
  {
    id: 'forest',
    name: '숲의 아침',
    paint: 'linear-gradient(140deg, #c6e3dc, #edf4dc 55%, #cee5ee)',
    darkPaint: 'linear-gradient(140deg, #1b2e2a, #212a22 55%, #1c2a33)',
  },
  {
    id: 'lavender',
    name: '라벤더',
    paint: 'linear-gradient(135deg, #dcd5f3, #f5e6ef 55%, #d5e5fa)',
    darkPaint: 'linear-gradient(135deg, #27223a, #2f2331 55%, #1f283b)',
  },
  {
    id: 'ocean',
    name: '바다 안개',
    paint: 'linear-gradient(145deg, #d7ecfa, #eef6fb 55%, #d5e6f4)',
    darkPaint: 'linear-gradient(145deg, #182a38, #1c2430 55%, #162333)',
  },
  {
    id: 'sunset',
    name: '노을빛',
    paint: 'linear-gradient(135deg, #ffebe0, #fff4e6 52%, #fbe8f2)',
    darkPaint: 'linear-gradient(135deg, #3b2224, #33241d 52%, #2c1f2f)',
  },
  {
    id: 'aurora',
    name: '오로라',
    paint: 'linear-gradient(135deg, #daf3ec, #eceefc 52%, #e2f1fc)',
    darkPaint: 'linear-gradient(135deg, #16302d, #22233a 52%, #172b38)',
  },
  {
    id: 'paper',
    name: '종이 결',
    paint: 'repeating-linear-gradient(0deg, color-mix(in srgb, var(--ink) 5%, transparent) 0 1px, transparent 1px 14px), linear-gradient(180deg, #faf4ea, #f3e9db)',
    darkPaint: 'repeating-linear-gradient(0deg, color-mix(in srgb, var(--ink) 7%, transparent) 0 1px, transparent 1px 14px), linear-gradient(180deg, #2b2622, #231f1c)',
  },
  {
    id: 'accentGlow',
    name: '테마 빛',
    paint: 'radial-gradient(circle at 18% 15%, color-mix(in srgb, var(--accent) 9%, transparent), transparent 60%), radial-gradient(circle at 85% 85%, color-mix(in srgb, var(--accent) 7%, transparent), transparent 58%), var(--bg)',
    darkPaint: 'radial-gradient(circle at 18% 15%, color-mix(in srgb, var(--accent) 26%, transparent), transparent 64%), radial-gradient(circle at 85% 85%, color-mix(in srgb, var(--accent) 18%, transparent), transparent 62%), var(--bg)',
  },
  {
    id: 'nightsky',
    name: '밤하늘',
    paint: 'radial-gradient(circle at 22% 24%, #ffffff 0 1.2px, transparent 1.6px), radial-gradient(circle at 76% 32%, #ffffff 0 1.1px, transparent 1.5px), radial-gradient(circle at 54% 72%, #ffffff 0 1px, transparent 1.4px), linear-gradient(155deg, #e8effc, #f2f5fd 55%, #e5ecfa)',
    darkPaint: 'radial-gradient(circle at 22% 24%, rgba(255, 255, 255, 0.45) 0 1.2px, transparent 1.6px), radial-gradient(circle at 76% 32%, rgba(255, 255, 255, 0.35) 0 1.1px, transparent 1.5px), radial-gradient(circle at 54% 72%, rgba(255, 255, 255, 0.3) 0 1px, transparent 1.4px), linear-gradient(155deg, #161d31, #1b2238 55%, #121728)',
  },
  {
    id: 'dots',
    name: '작은 점',
    paint: 'radial-gradient(color-mix(in srgb, var(--ink) 12%, transparent) 1.5px, transparent 1.5px) 0 0 / 18px 18px, var(--bg)',
  },
  {
    id: 'grid',
    name: '모눈종이',
    paint: 'linear-gradient(color-mix(in srgb, var(--ink) 12%, transparent) 1px, transparent 1px) 0 0 / 26px 26px, linear-gradient(90deg, color-mix(in srgb, var(--ink) 12%, transparent) 1px, transparent 1px) 0 0 / 26px 26px, var(--bg)',
  },
] as const);

export function resolveBackgroundPaint(presetId: string, dark: boolean): string {
  const preset = BACKGROUNDS.find(item => item.id === presetId);
  if (!preset) return 'var(--bg)';
  return dark && preset.darkPaint ? preset.darkPaint : preset.paint;
}

export const BACKGROUND_LIMITS = {
  maxImages: 12,
  maxFileBytes: 10 * 1024 * 1024,
  maxTotalBytes: 40 * 1024 * 1024,
  maxDimension: 8192,
  maxPixels: 32_000_000,
  maxOutputDimension: 2560,
  thumbDimension: 320,
} as const;

export const BACKGROUND_DB_NAME = 'molliplog-background';
export const BACKGROUND_DB_VERSION = 2;

export type BackgroundImageMeta = {
  id: string;
  name: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  createdAt: number;
};

export type BackgroundPrefs = {
  preset: string;
  brightness: number;
  opacity: number;
  imageStrength: number;
  imageFit: 'cover' | 'contain';
  shade?: number;
  activeImageId?: string | null;
  revision?: number;
};

export type PreparedBackgroundAsset = {
  name: string;
  mime: string;
  width: number;
  height: number;
  bytes: Uint8Array<ArrayBuffer>;
  thumbBytes: Uint8Array<ArrayBuffer>;
  thumbMime: string;
};

export type BackgroundStoreSnapshot = {
  prefs: BackgroundPrefs;
  gallery: BackgroundImageMeta[];
  activeImage?: Blob;
  thumbnails: Record<string, Blob>;
};

type StoredBackgroundRecord = {
  version: 1;
  bytes: Uint8Array<ArrayBuffer>;
  mime: string;
  thumbBytes?: Uint8Array<ArrayBuffer>;
  thumbMime?: string;
};

export const DEFAULT_BACKGROUND: BackgroundPrefs = {
  preset: 'default',
  brightness: 100,
  opacity: 95,
  imageStrength: 35,
  imageFit: 'cover',
  shade: 60,
};

export function normalizeBackgroundImageName(filename?: string): string {
  const base = (filename ?? '').split(/[\\/]/).pop() ?? '';
  const withoutExt = base.replace(/\.[^.]+$/, '').replace(/\s+/g, ' ').trim();
  return (withoutExt || 'Background').slice(0, 40);
}

export function normalizeBackground(value: Partial<BackgroundPrefs> | null | undefined): BackgroundPrefs {
  const limit = (n: unknown, min: number, fallback: number) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(100, n)) : fallback;
  const normalized: BackgroundPrefs = {
    preset: value?.preset === 'image' || BACKGROUNDS.some(p => p.id === value?.preset) ? value!.preset! : 'default',
    brightness: limit(value?.brightness, 50, 100),
    opacity: limit(value?.opacity, 90, 95),
    imageStrength: limit(value?.imageStrength, 0, 35),
    imageFit: value?.imageFit === 'contain' ? 'contain' : 'cover',
    shade: Math.min(85, limit(value?.shade, 35, 60)),
  };
  if (typeof value?.activeImageId === 'string' && value.activeImageId.trim()) {
    normalized.activeImageId = value.activeImageId.trim();
  }
  if (typeof value?.revision === 'number' && Number.isFinite(value.revision) && value.revision >= 0) {
    normalized.revision = Math.floor(value.revision);
  }
  return normalized;
}

function normalizeGallery(value: unknown): BackgroundImageMeta[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: BackgroundImageMeta[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<BackgroundImageMeta>;
    if (typeof item.id !== 'string' || !item.id.trim() || seen.has(item.id)) continue;
    seen.add(item.id);
    result.push({
      id: item.id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 40) : 'Background',
      mime: typeof item.mime === 'string' && item.mime ? item.mime : 'image/webp',
      width: typeof item.width === 'number' && Number.isFinite(item.width) && item.width >= 0 ? Math.floor(item.width) : 0,
      height: typeof item.height === 'number' && Number.isFinite(item.height) && item.height >= 0 ? Math.floor(item.height) : 0,
      bytes: typeof item.bytes === 'number' && Number.isFinite(item.bytes) && item.bytes >= 0 ? Math.floor(item.bytes) : 0,
      createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : 0,
    });
    if (result.length >= BACKGROUND_LIMITS.maxImages) break;
  }
  return result;
}

function toOwnedBytes(value: unknown): Uint8Array<ArrayBuffer> | null {
  if (value instanceof Uint8Array) {
    const out = new Uint8Array(value.byteLength);
    out.set(value);
    return out;
  }
  if (ArrayBuffer.isView(value)) {
    const src = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const out = new Uint8Array(src.byteLength);
    out.set(src);
    return out;
  }
  if (value instanceof ArrayBuffer) {
    const out = new Uint8Array(value.byteLength);
    out.set(new Uint8Array(value));
    return out;
  }
  return null;
}

function recordToBlobs(record: unknown): { full?: Blob; thumb?: Blob } {
  if (record instanceof Blob) return { full: record, thumb: record };
  if (!record || typeof record !== 'object') return {};
  const stored = record as Partial<StoredBackgroundRecord>;
  const bytes = toOwnedBytes(stored.bytes);
  if (!bytes) return {};
  const mime = typeof stored.mime === 'string' && stored.mime ? stored.mime : 'image/webp';
  const full = new Blob([bytes], { type: mime });
  const thumbBytes = toOwnedBytes(stored.thumbBytes);
  const thumbMime = typeof stored.thumbMime === 'string' && stored.thumbMime ? stored.thumbMime : mime;
  const thumb = thumbBytes ? new Blob([thumbBytes], { type: thumbMime }) : full;
  return { full, thumb };
}

function openBackgroundDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let blocked = false;
    const open = indexedDB.open(BACKGROUND_DB_NAME, BACKGROUND_DB_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('appearance')) db.createObjectStore('appearance');
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images');
    };
    open.onerror = () => reject(open.error ?? new Error(tr("배경 저장소를 열지 못했어요.")));
    open.onblocked = () => {
      blocked = true;
      reject(new Error(tr("배경 저장소를 열지 못했어요. 다른 창을 닫고 다시 시도해 주세요.")));
    };
    open.onsuccess = () => {
      const db = open.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

function readLegacyImageBlob(db: IDBDatabase): Promise<Blob | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('appearance', 'readonly');
    const req = tx.objectStore('appearance').get('image');
    tx.oncomplete = () => resolve(req.result instanceof Blob ? req.result : null);
    tx.onabort = () => reject(tx.error ?? new Error(tr("배경 저장소를 읽지 못했어요.")));
    tx.onerror = () => { /* abort reports failure */ };
  });
}

/** One-time idempotent migration from v1 single Blob ('appearance'/'image') to v2 multi-image gallery. */
async function migrateLegacyBackground(db: IDBDatabase): Promise<void> {
  const legacyBlob = await readLegacyImageBlob(db);
  if (!legacyBlob) return;
  const legacyBytes = toOwnedBytes(await legacyBlob.arrayBuffer());
  if (!legacyBytes) return;
  const detected = detectBackgroundImageType(legacyBytes);
  const mime = detected ?? (legacyBlob.type || 'image/webp');
  const header = detected ? inspectBackgroundHeader(legacyBytes, detected) : null;
  const legacyId = 'legacy-image';

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['appearance', 'images'], 'readwrite');
    const appearance = tx.objectStore('appearance');
    const images = tx.objectStore('images');
    const imageReq = appearance.get('image');
    const galleryReq = appearance.get('gallery');
    const prefsReq = appearance.get('prefs');
    let pending = 3;
    const finishRead = () => {
      pending -= 1;
      if (pending > 0) return;
      if (!(imageReq.result instanceof Blob)) return;
      const gallery = normalizeGallery(galleryReq.result);
      const prefs = normalizeBackground(prefsReq.result);
      const record: StoredBackgroundRecord = { version: 1, bytes: legacyBytes, mime };
      images.put(record, legacyId);
      const nextGallery = gallery.some(item => item.id === legacyId)
        ? gallery
        : [
            ...gallery,
            {
              id: legacyId,
              name: 'Background',
              mime,
              width: header?.width ?? 0,
              height: header?.height ?? 0,
              bytes: legacyBytes.byteLength,
              createdAt: Date.now(),
            },
          ].slice(0, BACKGROUND_LIMITS.maxImages);
      if (!prefs.activeImageId) prefs.activeImageId = legacyId;
      appearance.put(nextGallery, 'gallery');
      appearance.put(prefs, 'prefs');
      appearance.delete('image');
    };
    imageReq.onsuccess = finishRead;
    galleryReq.onsuccess = finishRead;
    prefsReq.onsuccess = finishRead;
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error(tr("배경을 저장하지 못했어요.")));
    tx.onerror = () => { /* abort reports failure */ };
  });
}

async function withBackgroundDb<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openBackgroundDb();
  try {
    await migrateLegacyBackground(db);
    return await run(db);
  } finally {
    db.close();
  }
}

function readSnapshotInTx(
  tx: IDBTransaction,
  appearance: IDBObjectStore,
  images: IDBObjectStore,
): Promise<BackgroundStoreSnapshot> {
  return new Promise((resolve, reject) => {
    const prefsReq = appearance.get('prefs');
    const galleryReq = appearance.get('gallery');
    let snapshot: BackgroundStoreSnapshot | null = null;
    let baseDone = 0;

    const loadImages = () => {
      baseDone += 1;
      if (baseDone < 2) return;
      const rawPrefs = normalizeBackground(prefsReq.result);
      const gallery = normalizeGallery(galleryReq.result);
      if (gallery.length === 0) {
        const cleanedPrefs = { ...rawPrefs };
        delete cleanedPrefs.activeImageId;
        snapshot = { prefs: cleanedPrefs, gallery: [], activeImage: undefined, thumbnails: {} };
        return;
      }
      const records = new Map<string, unknown>();
      let remaining = gallery.length;
      for (const meta of gallery) {
        const req = images.get(meta.id);
        req.onsuccess = () => {
          if (req.result !== undefined) records.set(meta.id, req.result);
          remaining -= 1;
          if (remaining > 0) return;
          const validGallery = gallery.filter(item => records.has(item.id));
          const thumbnails: Record<string, Blob> = {};
          for (const item of validGallery) {
            const blobs = recordToBlobs(records.get(item.id));
            if (blobs.thumb) thumbnails[item.id] = blobs.thumb;
          }
          const activeId = rawPrefs.activeImageId && records.has(rawPrefs.activeImageId)
            ? rawPrefs.activeImageId
            : validGallery[0]?.id;
          const activeImage = activeId ? recordToBlobs(records.get(activeId)).full : undefined;
          const nextPrefs = { ...rawPrefs };
          if (activeId) nextPrefs.activeImageId = activeId;
          else delete nextPrefs.activeImageId;
          snapshot = { prefs: nextPrefs, gallery: validGallery, activeImage, thumbnails };
        };
      }
    };

    prefsReq.onsuccess = loadImages;
    galleryReq.onsuccess = loadImages;
    tx.oncomplete = () => resolve(snapshot ?? { prefs: DEFAULT_BACKGROUND, gallery: [], activeImage: undefined, thumbnails: {} });
    tx.onabort = () => reject(tx.error ?? new Error(tr("배경 저장소를 읽지 못했어요.")));
    tx.onerror = () => { /* abort reports failure */ };
  });
}

// Device-local artwork is deliberately outside the records / backup database.
export function loadBackgroundStore(): Promise<BackgroundStoreSnapshot> {
  return withBackgroundDb(db => {
    const tx = db.transaction(['appearance', 'images'], 'readonly');
    return readSnapshotInTx(tx, tx.objectStore('appearance'), tx.objectStore('images'));
  });
}

export function loadBackgroundImage(id: string): Promise<Blob | undefined> {
  return withBackgroundDb(db => new Promise((resolve, reject) => {
    const tx = db.transaction('images', 'readonly');
    const req = tx.objectStore('images').get(id);
    tx.oncomplete = () => resolve(recordToBlobs(req.result).full);
    tx.onabort = () => reject(tx.error ?? new Error(tr("배경 저장소를 읽지 못했어요.")));
    tx.onerror = () => { /* abort reports failure */ };
  }));
}

export function saveBackgroundPrefs(prefs: BackgroundPrefs): Promise<BackgroundPrefs> {
  return withBackgroundDb(db => new Promise((resolve, reject) => {
    const tx = db.transaction('appearance', 'readwrite');
    const store = tx.objectStore('appearance');
    const existingReq = store.get('prefs');
    let saved = normalizeBackground(prefs);
    existingReq.onsuccess = () => {
      const existing = normalizeBackground(existingReq.result);
      const existingRev = existing.revision ?? 0;
      const incomingRev = prefs.revision ?? 0;
      const nextRevision = Math.max(existingRev, incomingRev) + 1;
      // Preserve another tab's newer image selection if this save is a stale slider-only flush.
      const preserveRemoteImage = existingRev > incomingRev
        && existing.preset === 'image' && prefs.preset === 'image'
        && existing.activeImageId && existing.activeImageId !== prefs.activeImageId;
      saved = normalizeBackground({
        ...prefs,
        ...(preserveRemoteImage ? { activeImageId: existing.activeImageId } : {}),
        revision: nextRevision,
      });
      store.put(saved, 'prefs');
    };
    tx.oncomplete = () => resolve(saved);
    tx.onabort = () => reject(tx.error ?? new Error(tr("배경을 저장하지 못했어요.")));
    tx.onerror = () => { /* abort reports failure */ };
  }));
}

export function addBackgroundImage(
  asset: PreparedBackgroundAsset,
  options?: { activate?: boolean; prefs?: BackgroundPrefs },
): Promise<{
  meta: BackgroundImageMeta;
  prefs: BackgroundPrefs;
  gallery: BackgroundImageMeta[];
  activeImage?: Blob;
  thumb: Blob;
}> {
  return withBackgroundDb(db => new Promise((resolve, reject) => {
    const tx = db.transaction(['appearance', 'images'], 'readwrite');
    const appearance = tx.objectStore('appearance');
    const images = tx.objectStore('images');
    const galleryReq = appearance.get('gallery');
    const prefsReq = appearance.get('prefs');
    let pending = 2;
    let rejection: Error | null = null;
    let result: {
      meta: BackgroundImageMeta;
      prefs: BackgroundPrefs;
      gallery: BackgroundImageMeta[];
      activeImage?: Blob;
      thumb: Blob;
    } | null = null;

    const finishRead = () => {
      pending -= 1;
      if (pending > 0) return;
      const gallery = normalizeGallery(galleryReq.result);
      const existingPrefs = normalizeBackground(prefsReq.result);
      if (gallery.length >= BACKGROUND_LIMITS.maxImages) {
        rejection = new Error(tr("배경 이미지는 최대 {0}장까지 저장할 수 있어요.", BACKGROUND_LIMITS.maxImages));
        tx.abort();
        return;
      }
      const currentBytes = gallery.reduce((sum, item) => sum + item.bytes, 0);
      if (currentBytes + asset.bytes.byteLength > BACKGROUND_LIMITS.maxTotalBytes) {
        const limitMb = Math.round(BACKGROUND_LIMITS.maxTotalBytes / (1024 * 1024));
        rejection = new Error(tr("배경 보관함 용량(최대 {0}MB)을 초과했어요. 다른 이미지를 삭제한 뒤 다시 추가해 주세요.", limitMb));
        tx.abort();
        return;
      }

      const id = `bg-${uid()}`;
      const meta: BackgroundImageMeta = {
        id,
        name: normalizeBackgroundImageName(asset.name),
        mime: asset.mime || 'image/webp',
        width: asset.width,
        height: asset.height,
        bytes: asset.bytes.byteLength,
        createdAt: Date.now(),
      };
      const record: StoredBackgroundRecord = {
        version: 1,
        bytes: asset.bytes,
        mime: meta.mime,
        thumbBytes: asset.thumbBytes,
        thumbMime: asset.thumbMime || meta.mime,
      };
      images.put(record, id);
      const nextGallery = [...gallery, meta];
      appearance.put(nextGallery, 'gallery');

      const basePrefs = options?.prefs ? normalizeBackground(options.prefs) : existingPrefs;
      const nextRevision = Math.max(existingPrefs.revision ?? 0, basePrefs.revision ?? 0) + 1;
      const activate = options?.activate !== false;
      const nextPrefs = normalizeBackground({
        ...basePrefs,
        ...(activate ? { preset: 'image', activeImageId: id } : { activeImageId: basePrefs.activeImageId ?? id }),
        revision: nextRevision,
      });
      appearance.put(nextPrefs, 'prefs');

      const blobs = recordToBlobs(record);
      result = {
        meta,
        prefs: nextPrefs,
        gallery: nextGallery,
        activeImage: activate ? blobs.full : undefined,
        thumb: blobs.thumb ?? blobs.full!,
      };
    };

    galleryReq.onsuccess = finishRead;
    prefsReq.onsuccess = finishRead;
    tx.oncomplete = () => {
      if (result) resolve(result);
      else reject(new Error(tr("배경을 저장하지 못했어요.")));
    };
    tx.onabort = () => reject(rejection ?? tx.error ?? new Error(tr("배경을 저장하지 못했어요.")));
    tx.onerror = () => { /* abort reports failure */ };
  }));
}

export function removeBackgroundImage(id: string): Promise<BackgroundStoreSnapshot> {
  return withBackgroundDb(async db => {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['appearance', 'images'], 'readwrite');
      const appearance = tx.objectStore('appearance');
      const images = tx.objectStore('images');
      const galleryReq = appearance.get('gallery');
      const prefsReq = appearance.get('prefs');
      let pending = 2;

      const finishRead = () => {
        pending -= 1;
        if (pending > 0) return;
        const gallery = normalizeGallery(galleryReq.result);
        const prefs = normalizeBackground(prefsReq.result);
        const removedIndex = gallery.findIndex(item => item.id === id);
        const nextGallery = gallery.filter(item => item.id !== id);
        images.delete(id);
        appearance.put(nextGallery, 'gallery');

        const nextRevision = (prefs.revision ?? 0) + 1;
        let nextActiveId: string | undefined = prefs.activeImageId ?? undefined;
        let nextPreset = prefs.preset;
        if (nextGallery.length === 0) {
          nextActiveId = undefined;
          if (nextPreset === 'image') nextPreset = 'default';
        } else if (!nextActiveId || nextActiveId === id || !nextGallery.some(item => item.id === nextActiveId)) {
          const fallbackIndex = removedIndex >= 0 ? Math.min(removedIndex, nextGallery.length - 1) : 0;
          nextActiveId = nextGallery[fallbackIndex]?.id ?? nextGallery[0].id;
        }
        const nextPrefs = normalizeBackground({
          ...prefs,
          preset: nextPreset,
          activeImageId: nextActiveId ?? null,
          revision: nextRevision,
        });
        appearance.put(nextPrefs, 'prefs');
      };

      galleryReq.onsuccess = finishRead;
      prefsReq.onsuccess = finishRead;
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error(tr("배경을 저장하지 못했어요.")));
      tx.onerror = () => { /* abort reports failure */ };
    });

    const readTx = db.transaction(['appearance', 'images'], 'readonly');
    return readSnapshotInTx(readTx, readTx.objectStore('appearance'), readTx.objectStore('images'));
  });
}

type BackgroundData = { prefs: BackgroundPrefs; image?: Blob };

function toLegacyPrefs(prefs: BackgroundPrefs, requested?: Partial<BackgroundPrefs>): BackgroundPrefs {
  const out = normalizeBackground(prefs);
  if (requested?.activeImageId === undefined) delete out.activeImageId;
  if (requested?.revision === undefined) delete out.revision;
  return out;
}

/** Backward-compatible single-image facade backed by the IndexedDB v2 store. */
export async function backgroundStorage(change?: { prefs: BackgroundPrefs; image?: Blob | null }): Promise<BackgroundData> {
  const uploadBytes = change?.image ? toOwnedBytes(await change.image.arrayBuffer()) : null;
  const uploadMime = change?.image?.type || 'image/webp';

  return withBackgroundDb(async db => {
    if (change) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['appearance', 'images'], 'readwrite');
        const appearance = tx.objectStore('appearance');
        const images = tx.objectStore('images');
        const galleryReq = appearance.get('gallery');
        const prefsReq = appearance.get('prefs');
        let pending = 2;

        const finishRead = () => {
          pending -= 1;
          if (pending > 0) return;
          const gallery = normalizeGallery(galleryReq.result);
          const existingPrefs = normalizeBackground(prefsReq.result);
          let nextGallery = gallery;
          let nextActiveId = change.prefs.activeImageId ?? existingPrefs.activeImageId ?? gallery[0]?.id;

          if (change.image === null) {
            if (nextActiveId) {
              images.delete(nextActiveId);
              nextGallery = gallery.filter(item => item.id !== nextActiveId);
            }
            nextActiveId = nextGallery[0]?.id;
            appearance.put(nextGallery, 'gallery');
          } else if (uploadBytes) {
            const targetId = nextActiveId && gallery.some(item => item.id === nextActiveId)
              ? nextActiveId
              : `bg-${uid()}`;
            const detected = detectBackgroundImageType(uploadBytes);
            const header = detected ? inspectBackgroundHeader(uploadBytes, detected) : null;
            const meta: BackgroundImageMeta = {
              id: targetId,
              name: 'Background',
              mime: detected ?? uploadMime,
              width: header?.width ?? 0,
              height: header?.height ?? 0,
              bytes: uploadBytes.byteLength,
              createdAt: Date.now(),
            };
            const record: StoredBackgroundRecord = {
              version: 1,
              bytes: uploadBytes,
              mime: meta.mime,
            };
            images.put(record, targetId);
            nextGallery = gallery.some(item => item.id === targetId)
              ? gallery.map(item => (item.id === targetId ? meta : item))
              : [...gallery, meta].slice(-BACKGROUND_LIMITS.maxImages);
            nextActiveId = targetId;
            appearance.put(nextGallery, 'gallery');
          }

          const nextPrefs = normalizeBackground({
            ...change.prefs,
            activeImageId: nextActiveId ?? null,
            revision: change.prefs.revision ?? existingPrefs.revision,
          });
          appearance.put(nextPrefs, 'prefs');
        };

        galleryReq.onsuccess = finishRead;
        prefsReq.onsuccess = finishRead;
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error(tr("배경을 저장하지 못했어요.")));
        tx.onerror = () => { /* abort reports failure */ };
      });
    }

    const readTx = db.transaction(['appearance', 'images'], 'readonly');
    const snapshot = await readSnapshotInTx(readTx, readTx.objectStore('appearance'), readTx.objectStore('images'));
    return {
      prefs: toLegacyPrefs(snapshot.prefs, change?.prefs),
      image: snapshot.activeImage,
    };
  });
}

type BackgroundMime = 'image/png' | 'image/jpeg' | 'image/webp';
const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));

function detectBackgroundImageType(bytes: Uint8Array): BackgroundMime | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp';
  return null;
}

function inspectBackgroundHeader(bytes: Uint8Array, mime: BackgroundMime): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === 'image/png') {
    if (bytes.length < 24 || ascii(bytes, 12, 4) !== 'IHDR') return null;
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (mime === 'image/webp') {
    if (bytes.length < 25) return null;
    const chunk = ascii(bytes, 12, 4);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      return {
        width: 1 + bytes[24] + bytes[25] * 256 + bytes[26] * 65536,
        height: 1 + bytes[27] + bytes[28] * 256 + bytes[29] * 65536,
      };
    }
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    }
    return null;
  }
  // JPEG: scan markers before Start of Scan (0xDA) to read Start of Frame dimensions.
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset++];
    if (marker === 0x00 || marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > bytes.length) return null;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 7) return null;
      return { height: view.getUint16(offset + 3), width: view.getUint16(offset + 5) };
    }
    offset += length;
  }
  return null;
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error(tr("이미지를 변환하지 못했어요.")))),
      mime,
      quality,
    ),
  );
}

async function encodeScaledBitmap(
  bitmap: ImageBitmap,
  maxDimension: number,
  quality: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(tr("이미지를 준비하지 못했어요."));
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  let blob = await canvasToBlob(canvas, 'image/webp', quality);
  // Some WebViews silently fall back to huge PNG when WebP encoding is unsupported; use JPEG instead.
  if (blob.type && blob.type !== 'image/webp') {
    const jpeg = await canvasToBlob(canvas, 'image/jpeg', quality).catch(() => null);
    if (jpeg && jpeg.type === 'image/jpeg' && (jpeg.size < blob.size || blob.type === 'image/png')) {
      blob = jpeg;
    }
  }
  return { blob, width: canvas.width, height: canvas.height };
}

async function decodeValidatedBackground(file: File): Promise<ImageBitmap> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error(tr("PNG, JPG, WebP 이미지를 골라 주세요."));
  }
  if (file.size > BACKGROUND_LIMITS.maxFileBytes) {
    throw new Error(tr("10MB 이하의 이미지를 골라 주세요."));
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const detected = detectBackgroundImageType(bytes);
  if (!detected) throw new Error(tr("이미지를 읽지 못했어요. 다른 파일을 골라 주세요."));
  const header = inspectBackgroundHeader(bytes, detected);
  if (!header || !Number.isInteger(header.width) || !Number.isInteger(header.height) || header.width < 1 || header.height < 1) {
    throw new Error(tr("이미지를 읽지 못했어요. 다른 파일을 골라 주세요."));
  }
  if (
    header.width * header.height > BACKGROUND_LIMITS.maxPixels
    || Math.max(header.width, header.height) > BACKGROUND_LIMITS.maxDimension
  ) {
    throw new Error(tr("이미지가 너무 커요. 가로·세로 8,192px, 3,200만 화소 이하로 줄여 주세요."));
  }
  const bitmap = await createImageBitmap(new Blob([bytes], { type: detected })).catch(() => {
    throw new Error(tr("이미지를 읽지 못했어요. 다른 파일을 골라 주세요."));
  });
  if (
    bitmap.width * bitmap.height > BACKGROUND_LIMITS.maxPixels
    || Math.max(bitmap.width, bitmap.height) > BACKGROUND_LIMITS.maxDimension
  ) {
    bitmap.close();
    throw new Error(tr("이미지가 너무 커요. 가로·세로 8,192px, 3,200만 화소 이하로 줄여 주세요."));
  }
  return bitmap;
}

export async function prepareBackground(file: File): Promise<Blob> {
  const bitmap = await decodeValidatedBackground(file);
  try {
    const encoded = await encodeScaledBitmap(bitmap, BACKGROUND_LIMITS.maxOutputDimension, 0.88);
    return encoded.blob;
  } finally {
    bitmap.close();
  }
}

export async function prepareBackgroundAsset(file: File): Promise<PreparedBackgroundAsset> {
  const bitmap = await decodeValidatedBackground(file);
  try {
    const full = await encodeScaledBitmap(bitmap, BACKGROUND_LIMITS.maxOutputDimension, 0.88);
    const thumb = await encodeScaledBitmap(bitmap, BACKGROUND_LIMITS.thumbDimension, 0.78);
    const bytes = toOwnedBytes(await full.blob.arrayBuffer());
    const thumbBytes = toOwnedBytes(await thumb.blob.arrayBuffer());
    if (!bytes || !thumbBytes) throw new Error(tr("이미지를 준비하지 못했어요."));
    return {
      name: normalizeBackgroundImageName(file.name),
      mime: full.blob.type || 'image/webp',
      width: full.width,
      height: full.height,
      bytes,
      thumbBytes,
      thumbMime: thumb.blob.type || full.blob.type || 'image/webp',
    };
  } finally {
    bitmap.close();
  }
}
