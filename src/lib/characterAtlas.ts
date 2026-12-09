import { tr } from '../i18n';
import { CHARACTER_LIMITS, motionName, pingPongFrames } from '../state/character';

/** One frame of a packed atlas, in the atlas image's pixels. */
export interface AtlasFrame {
  name: string;
  x: number; y: number; width: number; height: number;
  /** Stored turned 90° clockwise, as TexturePacker does to save space. */
  rotated: boolean;
  /** Where the stored pixels sit inside the untrimmed frame. */
  offsetX: number; offsetY: number; sourceWidth: number; sourceHeight: number;
}
export interface AtlasMotion { name: string; frames: number[] }
export interface CharacterAtlas { frames: AtlasFrame[]; motions: AtlasMotion[]; durations?: number[]; image?: string; warnings: string[] }

export const ATLAS_MAX_BYTES = 2 * 1024 * 1024;
const MAX_ATLAS_FRAMES = 2000;
const PACK_FORMAT = 'molliplog-character-v1';

type Obj = Record<string, unknown>;
const object = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);
const whole = (value: unknown, min = 0): value is number => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= 65_535;
const fail = (message: string): never => { throw new Error(message); };

function rect(value: unknown): { x: number; y: number; w: number; h: number } | null {
  if (!object(value)) return null;
  const w = value.w ?? value.width, h = value.h ?? value.height;
  return whole(value.x) && whole(value.y) && whole(w, 1) && whole(h, 1) ? { x: value.x, y: value.y, w, h } : null;
}

function frame(value: unknown, fallbackName: string): { frame: AtlasFrame; duration?: number } {
  if (!object(value)) return fail(tr("아틀라스 프레임 형식이 올바르지 않아요."));
  // TexturePacker and Aseprite nest the rectangle in "frame"; simpler tools put x, y, w, h at the top.
  const area = rect(value.frame) ?? rect(value);
  if (!area) return fail(tr("아틀라스 프레임 좌표(x, y, w, h)를 읽지 못했어요."));
  const name = typeof value.filename === 'string' ? value.filename : typeof value.name === 'string' ? value.name : fallbackName;
  const rotated = value.rotated === true;
  const placed = rect(value.spriteSourceSize);
  const source = object(value.sourceSize) && whole(value.sourceSize.w, 1) && whole(value.sourceSize.h, 1) ? { w: value.sourceSize.w, h: value.sourceSize.h } : null;
  let offsetX = 0, offsetY = 0, sourceWidth = area.w, sourceHeight = area.h;
  if (placed && source && placed.x + area.w <= source.w && placed.y + area.h <= source.h) {
    offsetX = placed.x; offsetY = placed.y; sourceWidth = source.w; sourceHeight = source.h;
  } else if (value.trimmed === true) {
    return fail(tr("'{0}' 프레임의 잘라낸 위치(spriteSourceSize, sourceSize)가 올바르지 않아요.", name));
  }
  const duration = typeof value.duration === 'number' && Number.isFinite(value.duration) ? Math.round(value.duration) : undefined;
  return { frame: { name, x: area.x, y: area.y, width: area.w, height: area.h, rotated, offsetX, offsetY, sourceWidth, sourceHeight }, duration };
}

function tagFrames(from: number, to: number, direction: unknown): number[] {
  const forward = Array.from({ length: to - from + 1 }, (_, index) => from + index);
  if (direction === 'reverse') return forward.reverse();
  if (direction === 'pingpong') return pingPongFrames(forward);
  if (direction === 'pingpong_reverse') return pingPongFrames(forward.reverse());
  return forward;
}

// "walk_01.png", "walk-2", "walk/0003" and "walk 3.aseprite" all belong to "walk".
const stem = (name: string) => name.replace(/\.[a-z0-9]{1,8}$/i, '').replace(/[\s_./-]*\d+$/, '').trim();

/**
 * Reads Aseprite, TexturePacker (hash or array, trimmed or rotated), PixiJS or Phaser animations,
 * and plain {x, y, w, h} lists. Frames keep file order, which is the order the tools export.
 */
export function parseCharacterAtlas(text: string): CharacterAtlas {
  let data: unknown;
  try { data = JSON.parse(text); } catch { return fail(tr("아틀라스 JSON을 읽지 못했어요. 파일이 손상됐는지 확인해 주세요.")); }
  if (object(data) && data.format === PACK_FORMAT) return fail(tr("캐릭터 팩 파일이에요. 캐릭터 목록의 \"캐릭터 팩 가져오기\"로 넣어 주세요."));
  let root: unknown = data;
  if (object(data) && Array.isArray(data.textures)) {
    if (data.textures.length !== 1) return fail(tr("여러 장으로 나뉜 아틀라스는 아직 넣을 수 없어요. 그림 한 장짜리로 내보내 주세요."));
    root = data.textures[0];
  }
  const list = Array.isArray(root) ? root : object(root) ? root.frames : undefined;
  const entries: [string, unknown][] = Array.isArray(list) ? list.map((item, index) => [String(index), item])
    : object(list) ? Object.entries(list) : fail(tr("아틀라스에서 frames 목록을 찾지 못했어요."));
  if (!entries.length) return fail(tr("아틀라스에 프레임이 없어요."));
  if (entries.length > MAX_ATLAS_FRAMES) return fail(tr("아틀라스 프레임이 너무 많아요."));
  const parsed = entries.map(([key, value]) => frame(value, key));
  const frames = parsed.map((item) => item.frame);
  const meta = object(root) && object(root.meta) ? root.meta : object(data) && object(data.meta) ? data.meta : undefined;
  const byName = new Map(frames.map((item, index) => [item.name, index]));
  const motions: AtlasMotion[] = [];
  const warnings: string[] = [];
  const add = (name: unknown, indices: number[]) => {
    if (typeof name !== 'string' || !name.trim() || !indices.length) return;
    if (indices.length > CHARACTER_LIMITS.maxImageFrames) warnings.push(tr("'{0}' 모션이 120장을 넘어 앞의 120장만 넣었어요.", name.trim()));
    motions.push({ name: name.trim().slice(0, CHARACTER_LIMITS.maxMotionName), frames: indices.slice(0, CHARACTER_LIMITS.maxImageFrames) });
  };
  const lookup = (value: unknown) => typeof value === 'number' && whole(value) && value < frames.length ? value
    : typeof value === 'string' ? byName.get(value) : undefined;
  // Aseprite: meta.frameTags = [{ name, from, to, direction }].
  for (const tag of meta && Array.isArray(meta.frameTags) ? meta.frameTags : []) {
    if (!object(tag) || !whole(tag.from) || !whole(tag.to) || tag.from > tag.to || tag.to >= frames.length) return fail(tr("아틀라스 태그의 프레임 범위가 올바르지 않아요."));
    let indices = tagFrames(tag.from, tag.to, tag.direction);
    // A long ping-pong would pass 120 entries; play it one way rather than cut the way back short.
    if (indices.length > CHARACTER_LIMITS.maxImageFrames) {
      indices = tagFrames(tag.from, tag.to, tag.direction === 'pingpong_reverse' ? 'reverse' : 'forward');
      if (typeof tag.name === 'string') warnings.push(tr("'{0}' 태그는 왕복하면 120장을 넘어서 한 방향으로만 넣었어요.", tag.name.trim()));
    }
    add(tag.name, indices);
  }
  // PixiJS and TexturePacker: animations = { name: [frame names] }.
  const animations = object(root) && object(root.animations) ? root.animations : undefined;
  for (const [name, names] of Object.entries(animations ?? {})) {
    if (Array.isArray(names)) add(name, names.map(lookup).filter((index): index is number => index !== undefined));
  }
  // Phaser: anims = [{ key, frames: [{ frame }] }].
  const anims = object(data) && Array.isArray(data.anims) ? data.anims : [];
  for (const anim of anims) {
    if (object(anim) && Array.isArray(anim.frames)) add(anim.key, anim.frames.map((item) => lookup(object(item) ? item.frame : item)).filter((index): index is number => index !== undefined));
  }
  // Without named animations, group runs of frames that share a name stem.
  if (!motions.length) {
    const groups: AtlasMotion[] = [];
    frames.forEach((item, index) => {
      const name = stem(motionName(item.name)) || tr("프레임");
      const last = groups[groups.length - 1];
      if (last?.name === name) last.frames.push(index);
      else groups.push({ name, frames: [index] });
    });
    // Only clean runs count: "a1 a2 b1 a3" is a numbering scheme, not two motions.
    if (groups.length > 1 && new Set(groups.map((group) => group.name)).size === groups.length) {
      for (const group of groups) add(group.name, group.frames);
    }
  }
  const durations = parsed.map((item) => item.duration);
  const timed = durations.every((ms): ms is number => ms !== undefined && ms >= 10 && ms <= 3_600_000);
  // Times under 10ms or on only some frames are in an unknown unit; guessing would play the motion at the wrong speed.
  if (!timed && durations.some((ms) => ms !== undefined)) warnings.push(tr("아틀라스의 프레임 시간이 10ms보다 짧거나 일부 프레임에만 있어서 쓰지 않았어요. 2단계에서 초당 프레임을 정해 주세요."));
  return {
    frames, motions: motions.slice(0, CHARACTER_LIMITS.maxMotions),
    ...(timed ? { durations: durations as number[] } : {}),
    ...(meta && typeof meta.image === 'string' ? { image: meta.image } : {}),
    warnings,
  };
}

const base = (name: string) => name.replace(/^.*[\\/]/, '').replace(/\.[^.]{1,8}$/, '').toLowerCase();
const isJson = (file: File) => /\.json$/i.test(file.name) || file.type === 'application/json';

export interface CharacterFileGroup { image: File; atlas?: CharacterAtlas; atlasName?: string }
/**
 * Splits dropped files into pictures, atlas pairs and character packs. An atlas pairs with the
 * picture of the same name, then the picture its meta.image names, then the only picture left.
 */
export async function groupCharacterFiles(files: File[]): Promise<{ groups: CharacterFileGroup[]; packs: File[]; errors: string[] }> {
  const images = files.filter((file) => !isJson(file));
  const groups: CharacterFileGroup[] = images.map((image) => ({ image }));
  const packs: File[] = [], errors: string[] = [];
  const atlases: { file: File; atlas: CharacterAtlas }[] = [];
  for (const file of files.filter(isJson)) {
    if (file.size > ATLAS_MAX_BYTES) {
      if (file.size <= CHARACTER_LIMITS.maxPackFileBytes && (await file.slice(0, 200).text()).includes(PACK_FORMAT)) packs.push(file);
      else errors.push(tr("{0}: 아틀라스 JSON은 2MB까지 넣을 수 있어요.", file.name));
      continue;
    }
    const text = await file.text();
    try {
      const data = JSON.parse(text) as unknown;
      if (object(data) && data.format === PACK_FORMAT) { packs.push(file); continue; }
    } catch { /* parseCharacterAtlas reports the syntax error. */ }
    try { atlases.push({ file, atlas: parseCharacterAtlas(text) }); } catch (error) { errors.push(`${file.name}: ${error instanceof Error ? error.message : tr("아틀라스를 읽지 못했어요.")}`); }
  }
  for (const { file, atlas } of atlases) {
    const free = groups.filter((group) => !group.atlas);
    const match = free.find((group) => base(group.image.name) === base(file.name))
      ?? (atlas.image ? free.find((group) => base(group.image.name) === base(atlas.image!)) : undefined)
      ?? (free.length === 1 && atlases.length === 1 ? free[0] : undefined);
    if (match) { match.atlas = atlas; match.atlasName = file.name; }
    else errors.push(tr("{0}: 짝이 되는 그림 파일{1}을 함께 골라 주세요.", file.name, atlas.image ? `(${atlas.image})` : ''));
  }
  return { groups, packs, errors };
}
