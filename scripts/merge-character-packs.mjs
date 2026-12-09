import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const CHARACTER_LIMITS = Object.freeze({
  maxFileBytes: 8 * 1024 * 1024,
  maxSourceDimension: 4096,
  maxFrameDimension: 256,
  maxImageFrames: 120,
  maxPackFrames: 300,
  maxPacks: 64,
  maxPackBytes: 30 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  maxMetadataBytes: 1024 * 1024,
  maxMotions: 64,
  maxMotionName: 40,
});
const CHARACTER_MOODS = ['idle', 'focus', 'rest', 'paused', 'cheer', 'sleepy'];
const CHARACTER_ID = /^[a-z0-9-]{1,40}$/;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);
const isInteger = (value, min, max) => isFiniteNumber(value) && Number.isInteger(value) && value >= min && value <= max;
const isValidId = value => typeof value === 'string' && CHARACTER_ID.test(value);
function check(condition, message = 'Invalid character pack schema') {
  if (!condition) throw new Error(message);
}

function validateCharacterImage(value) {
  check(isObject(value) && isValidId(value.id));
  check(value.mime === 'image/png' || value.mime === 'image/webp');
  check(isInteger(value.width, 1, CHARACTER_LIMITS.maxSourceDimension) && isInteger(value.height, 1, CHARACTER_LIMITS.maxSourceDimension));
  check(isInteger(value.bytes, 1, CHARACTER_LIMITS.maxPackBytes), 'Image size must be 30MB or less');
  check(isObject(value.grid) && isInteger(value.grid.columns, 1, 120) && isInteger(value.grid.rows, 1, 120));
  const { columns, rows } = value.grid;
  check(columns * rows <= CHARACTER_LIMITS.maxImageFrames, 'An image may contain at most 120 cells');
  check(value.width % columns === 0 && value.height % rows === 0, 'Image dimensions must divide evenly by grid');
  check(Math.max(value.width / columns, value.height / rows) <= CHARACTER_LIMITS.maxFrameDimension, 'Stored frame size must be 256px or less');
  check(Array.isArray(value.cells) && value.cells.length > 0 && value.cells.length <= CHARACTER_LIMITS.maxImageFrames);
  check(value.cells.every(cell => isInteger(cell, 0, columns * rows - 1)) && new Set(value.cells).size === value.cells.length);
  check(value.durations === undefined || (Array.isArray(value.durations) && value.durations.length === value.cells.length && value.durations.every(ms => isInteger(ms, 1, 3_600_000))));
  check(typeof value.sourceName === 'string' && value.sourceName.length <= 255);
  const cells = value.cells;
  check(value.motions === undefined || (Array.isArray(value.motions) && value.motions.length <= CHARACTER_LIMITS.maxMotions), 'An image may contain at most 64 motions');
  const motions = value.motions?.map(motion => {
    check(isObject(motion) && typeof motion.name === 'string' && motion.name.trim().length > 0 && motion.name.length <= CHARACTER_LIMITS.maxMotionName, 'Motion name must be 1..40 characters');
    check(Array.isArray(motion.frames) && motion.frames.length > 0 && motion.frames.length <= CHARACTER_LIMITS.maxImageFrames, 'Motion frames must be 1..120 entries');
    check(motion.frames.every(frame => typeof frame === 'number' && cells.includes(frame)), 'Motion frame out of usable cells');
    return { name: motion.name.trim(), frames: [...motion.frames] };
  });
  return {
    id: value.id,
    mime: value.mime,
    width: value.width,
    height: value.height,
    bytes: value.bytes,
    grid: { columns, rows },
    cells: [...cells],
    sourceName: value.sourceName,
    ...(value.durations === undefined ? {} : { durations: [...value.durations] }),
    ...(motions === undefined ? {} : { motions }),
  };
}

function validateAdjust(value) {
  check(isObject(value), 'Invalid clip adjustment');
  const { scale, offsetX, offsetY } = value;
  check(isFiniteNumber(scale) && scale >= 0.5 && scale <= 1.5
    && isFiniteNumber(offsetX) && Math.abs(offsetX) <= 60
    && isFiniteNumber(offsetY) && Math.abs(offsetY) <= 60,
    'Clip adjustment out of range');
  return { scale, offsetX, offsetY };
}

function validateCharacterPack(value) {
  check(isObject(value) && isValidId(value.id));
  check(typeof value.name === 'string' && value.name.trim().length > 0 && value.name.length <= 60, 'Character name must be 1..60 characters');
  check(isInteger(value.createdAt, 0, 8.64e15) && isInteger(value.updatedAt, value.createdAt, 8.64e15));
  check(Array.isArray(value.images) && value.images.length > 0 && value.images.length <= CHARACTER_LIMITS.maxPackFrames);
  const images = value.images.map(validateCharacterImage);
  check(new Set(images.map(image => image.id)).size === images.length, 'Duplicate image ID in pack');
  check(images.reduce((sum, image) => sum + image.cells.length, 0) <= CHARACTER_LIMITS.maxPackFrames, 'A character pack may contain at most 300 frames');
  check(images.reduce((sum, image) => sum + image.bytes, 0) <= CHARACTER_LIMITS.maxPackBytes, 'A character pack may use at most 30MB');
  check(isObject(value.states) && value.states.idle !== undefined, 'Character pack must define idle state');
  const states = {};
  for (const [mood, clip] of Object.entries(value.states)) {
    check(CHARACTER_MOODS.includes(mood) && isObject(clip));
    const image = images.find(item => item.id === clip.imageId);
    check(image, 'State references missing image');
    check(Array.isArray(clip.frames) && clip.frames.length > 0 && clip.frames.length <= CHARACTER_LIMITS.maxImageFrames, 'State clip must have 1..120 frames');
    check(clip.frames.every(frame => typeof frame === 'number' && image.cells.includes(frame)), 'State frame out of usable cells');
    check(isFiniteNumber(clip.fps) && (clip.fps === 0 || (clip.fps >= 1 && clip.fps <= 30)) && typeof clip.loop === 'boolean');
    states[mood] = {
      imageId: image.id,
      frames: [...clip.frames],
      fps: clip.fps,
      loop: clip.loop,
      ...(clip.adjust === undefined ? {} : { adjust: validateAdjust(clip.adjust) }),
    };
  }
  check(isObject(value.fit));
  const { fit } = value;
  check(isFiniteNumber(fit.scale) && fit.scale >= 0.5 && fit.scale <= 1.5);
  check(isFiniteNumber(fit.offsetX) && Math.abs(fit.offsetX) <= 60 && isFiniteNumber(fit.offsetY) && Math.abs(fit.offsetY) <= 60);
  check(typeof fit.shadow === 'boolean' && typeof fit.bounce === 'boolean' && typeof fit.pixelated === 'boolean');
  return {
    id: value.id,
    name: value.name.trim(),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    images,
    states,
    fit: {
      scale: fit.scale,
      offsetX: fit.offsetX,
      offsetY: fit.offsetY,
      shadow: fit.shadow,
      bounce: fit.bounce,
      pixelated: fit.pixelated,
    },
  };
}

function validateCharacterLibrary(value) {
  check(isObject(value) && value.version === 1 && Array.isArray(value.packs));
  check(value.packs.length <= CHARACTER_LIMITS.maxPacks, `Character library supports at most ${CHARACTER_LIMITS.maxPacks} packs`);
  const packs = value.packs.map(validateCharacterPack);
  check(new Set(packs.map(pack => pack.id)).size === packs.length, 'Duplicate pack ID in library');
  const images = packs.flatMap(pack => pack.images);
  check(new Set(images.map(image => image.id)).size === images.length, 'Duplicate image ID in library');
  check(images.reduce((sum, image) => sum + image.bytes, 0) <= CHARACTER_LIMITS.maxTotalBytes, 'Character library exceeds 128MB');
  check(value.activeId === null || packs.some(pack => pack.id === value.activeId), 'Active character pack not found');
  return { version: 1, activeId: value.activeId, packs };
}

function inspectImageHeader(bytes, mime) {
  if (mime === 'image/png') {
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.subarray(12, 16).toString('ascii') !== 'IHDR') {
      return null;
    }
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (mime === 'image/webp') {
    if (bytes.length < 25 || bytes.subarray(0, 4).toString('ascii') !== 'RIFF' || bytes.subarray(8, 12).toString('ascii') !== 'WEBP') {
      return null;
    }
    const chunk = bytes.subarray(12, 16).toString('ascii');
    if (chunk === 'VP8X' && bytes.length >= 30) {
      return {
        width: 1 + bytes[24] + bytes[25] * 256 + bytes[26] * 65536,
        height: 1 + bytes[27] + bytes[28] * 256 + bytes[29] * 65536,
      };
    }
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    }
  }
  return null;
}

function decodePackImage(dataUrl, image) {
  if (typeof dataUrl !== 'string') throw new Error(`Missing image data: ${image.id}`);
  const match = /^data:(image\/(?:png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match || match[1] !== image.mime || match[2].length % 4 !== 0
    || match[2].length > Math.ceil(CHARACTER_LIMITS.maxPackBytes / 3) * 4) {
    throw new Error(`Invalid image data URL: ${image.id}`);
  }
  const base64 = match[2];
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length !== (base64.length / 4) * 3 - padding) throw new Error(`Invalid base64 image: ${image.id}`);
  const header = inspectImageHeader(bytes, image.mime);
  if (bytes.length !== image.bytes || !header || header.width !== image.width || header.height !== image.height) {
    throw new Error(`Image metadata mismatch: ${image.id}`);
  }
  return bytes;
}

// Offline recovery/import: callers must close the app first. Existing packs,
// selection and image files are preserved; exceeding a limit never evicts data.
export function mergeCharacterPacks(directory, files, backupDirectory) {
  const listPath = path.join(directory, 'library.json');
  const expected = fs.readFileSync(listPath, 'utf8');
  const current = validateCharacterLibrary(JSON.parse(expected));
  const packs = [...current.packs], additions = [], images = new Map();
  for (const file of files) {
    const bundle = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isObject(bundle) || bundle.format !== 'molliplog-character-v1' || !isObject(bundle.images)) {
      throw new Error(`Invalid pack: ${file}`);
    }
    const pack = validateCharacterPack(bundle.pack);
    const existing = packs.find(item => item.id === pack.id);
    if (existing) {
      if (!isDeepStrictEqual(existing, pack)) throw new Error(`Existing pack differs: ${pack.name}`);
      continue;
    }
    for (const image of pack.images) {
      const bytes = decodePackImage(bundle.images[image.id], image);
      // Native storage keeps both PNG and WebP blobs at `${id}.png` and sniffs magic bytes.
      const target = path.join(directory, `${image.id}.png`);
      if (fs.existsSync(target) && !fs.readFileSync(target).equals(bytes)) throw new Error(`Existing image differs: ${image.id}`);
      if (images.has(target) && !images.get(target).equals(bytes)) throw new Error(`Conflicting image in import batch: ${image.id}`);
      images.set(target, bytes);
    }
    packs.push(pack); additions.push(pack.name);
  }
  const next = validateCharacterLibrary({ ...current, packs });
  const serialized = JSON.stringify(next);
  if (Buffer.byteLength(serialized) > CHARACTER_LIMITS.maxMetadataBytes) throw new Error('Character metadata exceeds 1MB');
  if (!additions.length) return { added: [], count: current.packs.length, activeId: current.activeId };
  if (fs.readFileSync(listPath, 'utf8') !== expected) throw new Error('Character library changed before backup');
  if (fs.existsSync(backupDirectory)) throw new Error('Use a new backup directory');
  fs.cpSync(directory, backupDirectory, { recursive: true, errorOnExist: true, force: false });
  for (const [target, bytes] of images) if (!fs.existsSync(target)) fs.writeFileSync(target, bytes, { flag: 'wx' });
  if (fs.readFileSync(listPath, 'utf8') !== expected) throw new Error('Character library changed; original list preserved');
  const temporary = path.join(directory, `library-${randomUUID()}.tmp`);
  const fd = fs.openSync(temporary, 'wx');
  try { fs.writeFileSync(fd, serialized); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, listPath);
  return { added: additions, count: next.packs.length, activeId: next.activeId, backupDirectory };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [directory, backupDirectory, ...files] = process.argv.slice(2);
  if (!directory || !backupDirectory || !files.length) throw new Error('Usage: node scripts/merge-character-packs.mjs CHARACTER_DIRECTORY BACKUP_DIRECTORY PACK_FILES... (close the app first)');
  console.log(JSON.stringify(mergeCharacterPacks(directory, files, backupDirectory), null, 2));
}
