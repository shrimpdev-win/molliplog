import { tr, localized } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { groupCharacterFiles, type CharacterAtlas } from '../lib/characterAtlas';
import {
  cellArea, characterSourceSize, exportCharacterPack, importCharacterAtlas, importCharacterImage, importCharacterPack, sheetLayout,
  type CharacterImageOptions, type ImportedCharacterImage, type SheetLayout,
} from '../lib/characterImport';
import { confirmDialog } from '../lib/confirm';
import { focusDialogOpener } from '../lib/dialogFocus';
import { nativePackPicker, packFileSources, withNativePackFiles, type PackFileSource } from '../lib/packPicker';
import { BUILTIN_CHARACTERS } from '../state/builtinCharacter';
import {
  CHARACTER_LIMITS, CHARACTER_MOODS, DEFAULT_FIT, autoAssign, isAuthoredSheet, makeClip, newCharacterId, suggestStates, validateCharacterPack,
  type CharacterClip, type CharacterImage, type CharacterPack,
} from '../state/character';
import { useCharacters } from '../state/characters';
import type { Mood } from '../state/types';
import { Character } from './Character';
import { MOODS, Numeric, StateBoard, moodLabel, useSharedBlobUrl } from './CharacterStates';
import { Dialog } from './DialogFrame';
import { Molly } from './Molly';
import { Select } from './Select';
import './CharacterSettings.css';

const STEPS = localized(['그림 넣기', '상태 연결', '맞추기']);
const errorText = (error: unknown) => error instanceof Error ? error.message : tr("캐릭터를 처리하지 못했어요. 다시 시도해 주세요.");
const formatFileError = (name: string, error: unknown) => {
  const text = errorText(error);
  return text.startsWith(`${name}:`) ? text : `${name}: ${text}`;
};
const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
const frameCount = (images: CharacterImage[]) => images.reduce((sum, image) => sum + image.cells.length, 0);
const linkedText = (assigned: { mood: Mood; motion: string }[]) => tr("이름을 보고 연결했어요: {0}. 다른 모션을 쓰려면 2단계에서 바꾸세요.", assigned.map(({ mood, motion }) => `${moodLabel(mood)} ← ${motion}`).join(', '));
function freshPack(): CharacterPack {
  return { id: newCharacterId(), name: '', createdAt: Date.now(), updatedAt: Date.now(), images: [], states: { idle: { imageId: '', frames: [], fps: 8, loop: true } }, fit: { ...DEFAULT_FIT } };
}
function defaultPackName(sourceName: string): string {
  return sourceName.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim().slice(0, 60);
}
function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

type Editor = { pack: CharacterPack; blobs?: Map<string, Blob>; isNew: boolean };

export function CharacterSettings() {
  useLocale();
  const characters = useCharacters();
  const { library, builtinId, loading, usageBytes } = characters;
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const editorOpener = useRef<HTMLElement | null>(null);
  const rememberEditorOpener = (event: { currentTarget: HTMLElement }) => {
    editorOpener.current = event.currentTarget;
    focusDialogOpener(event);
  };
  const full = library.packs.length >= CHARACTER_LIMITS.maxPacks;
  const act = async (operation: () => Promise<unknown>) => {
    setBusy(true); setMessage(null); setNotice(null);
    try { await operation(); } catch (error) { setMessage(errorText(error)); }
    finally { setBusy(false); }
  };
  const importPacks = async (files: PackFileSource[]) => {
    if (!files.length) return;
    if (full) throw new Error(tr("캐릭터는 {0}개까지 보관할 수 있어요. 먼저 하나를 지워 주세요.", CHARACTER_LIMITS.maxPacks));
    // One pack opens in the editor to check before saving; several go straight into the library.
    if (files.length === 1) { setEditor({ ...await importCharacterPack(await files[0].read()), isNew: true }); return; }
    const added: string[] = [], failed: string[] = [];
    let count = library.packs.length;
    for (const file of files) {
      if (count >= CHARACTER_LIMITS.maxPacks) { failed.push(tr("{0}: 캐릭터는 {1}개까지 보관할 수 있어요.", file.name, CHARACTER_LIMITS.maxPacks)); continue; }
      try {
        const { pack, blobs } = await importCharacterPack(await file.read());
        if (await characters.savePack(pack, blobs, false)) { added.push(pack.name); count += 1; }
        else failed.push(tr("{0}: 저장하지 못했어요. 아래 오류를 확인해 주세요.", file.name));
      } catch (error) { failed.push(formatFileError(file.name, error)); }
    }
    if (added.length) setNotice(tr("캐릭터 {0}개를 보관함에 넣었어요: {1}. 쓰려면 목록에서 고르세요.", added.length, added.join(', ')));
    if (failed.length) throw new Error(tr("{0}개는 넣지 못했어요.\n{1}", failed.length, failed.join('\n')));
  };
  return <section className="panel character-settings" aria-labelledby="character-settings-title">
    <h2 id="character-settings-title">{tr("캐릭터")}</h2>
    <p className="muted">{tr("직접 만들었거나 쓸 권한이 있는 그림으로 꾸며 보세요. 캐릭터는 이 기기에만 보관하며, 기록 백업과 동기화에는 포함되지 않아요.")}</p>
    {(message || characters.error) && <p className="character-error" role="alert">{message || characters.error}</p>}
    {notice && <p className="character-notice" role="status">{notice}</p>}
    {loading && <p role="status">{tr("캐릭터를 불러오는 중이에요…")}</p>}
    <div className="character-library" role="group" aria-label={tr("사용할 캐릭터")}>
      {BUILTIN_CHARACTERS.map((builtin) => {
        const active = library.activeId === null && builtinId === builtin.id;
        return <div key={builtin.id} className="character-card" data-builtin-id={builtin.id}>
          <button className="character-pick" disabled={loading || busy} aria-pressed={active} onClick={() => void act(() => characters.selectBuiltin(builtin.id))}>
            <Molly variant={builtin.id} size={64} /><span>{tr(builtin.label)}</span>{active && <span className="character-selected">{tr("✓ 사용 중")}</span>}
          </button>
        </div>;
      })}
      {library.packs.map((pack) => <div key={pack.id} className="character-card" data-pack-id={pack.id}>
        <button className="character-pick" disabled={loading || busy} aria-pressed={library.activeId === pack.id} onClick={() => void act(() => characters.selectPack(pack.id))}>
          <Character pack={pack} size={64} /><span>{pack.name}</span>{library.activeId === pack.id && <span className="character-selected">{tr("✓ 사용 중")}</span>}
        </button>
        <div className="character-card-actions">
          <button className="text-btn" disabled={busy} aria-label={tr("{0} 캐릭터 고치기", pack.name)} onClickCapture={rememberEditorOpener} onClick={() => setEditor({ pack, isNew: false })}>{tr("고치기")}</button>
          <button className="text-btn" disabled={busy} aria-label={tr("{0} 캐릭터 내보내기", pack.name)} onClick={() => void act(async () => {
            const blob = await exportCharacterPack(pack, characters.readImage);
            downloadBlob(blob, `${pack.name.replace(/[\\/:*?"<>|]/g, '-')}.molli-character.json`);
          })}>{tr("내보내기")}</button>
          <button className="text-btn" disabled={busy} aria-label={tr("{0} 캐릭터 지우기", pack.name)} onClickCapture={focusDialogOpener} onClick={async () => {
            if (await confirmDialog({ title: tr("'{0}' 캐릭터를 지울까요?", pack.name), message: library.activeId === pack.id ? tr("지금 쓰는 캐릭터예요. 지우면 몰리로 돌아가요.") : tr("이 기기에 저장한 캐릭터와 그림이 지워져요."), confirmLabel: tr("지우기"), tone: 'danger' })) await act(() => characters.deletePack(pack.id));
          }}>{tr("지우기")}</button>
        </div>
      </div>)}
    </div>
    <div className="character-buttons">
      <button className="btn" disabled={loading || busy || full} onClickCapture={rememberEditorOpener} onClick={() => setEditor({ pack: freshPack(), isNew: true })}>{tr("새 캐릭터 만들기")}</button>
      <button className="btn" disabled={loading || busy || full} onClickCapture={rememberEditorOpener} onClick={() => {
        if (nativePackPicker) void act(() => withNativePackFiles('character', importPacks));
        else fileRef.current?.click();
      }}>{tr("캐릭터 팩 가져오기")}</button>
      <input ref={fileRef} type="file" multiple accept="application/json,.json" aria-label={tr("캐릭터 팩 파일")} hidden onChange={(event) => {
        const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void act(() => importPacks(packFileSources(files)));
      }} />
    </div>
    <p className="muted character-usage">{tr("캐릭터 {0}개 · {1}MB / {2}MB{3}", library.packs.length, megabytes(usageBytes), megabytes(CHARACTER_LIMITS.maxLibraryBytes), full ? tr(" · 최대 {0}개를 보관하고 있어요", CHARACTER_LIMITS.maxPacks) : '')}</p>
    {characters.error && <button className="text-btn" disabled={busy || loading} onClick={() => void act(characters.reload)}>{tr("캐릭터 다시 불러오기")}</button>}
    {editor && <CharacterEditor initial={editor} returnFocus={editorOpener.current} onClose={() => setEditor(null)} />}
  </section>;
}

/** The original file behind an imported picture, kept so it can be cut again or redrawn sharp. */
interface Source { file: File; width: number; height: number; trim: boolean; options: CharacterImageOptions; atlas?: CharacterAtlas }
const canCut = (image: CharacterImage, source?: Source) => !image.durations && !image.motions?.length && !source?.atlas;

function CharacterEditor({ initial, onClose, returnFocus }: { initial: Editor; onClose: () => void; returnFocus: HTMLElement | null }) {
  useLocale();
  const characters = useCharacters();
  const [pack, setPack] = useState<CharacterPack>(() => structuredClone(initial.pack));
  const [blobs, setBlobs] = useState<Map<string, Blob>>(() => new Map(initial.blobs));
  const [sources, setSources] = useState<Map<string, Source>>(() => new Map());
  const [step, setStep] = useState(initial.blobs ? 1 : 0);
  const [mood, setMood] = useState<Mood>('idle');
  const [busy, setBusy] = useState(!initial.isNew);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [dirty, setDirty] = useState(initial.blobs !== undefined);
  const [gridId, setGridId] = useState<string | null>(null);
  const [darkPreview, setDarkPreview] = useState(false);
  const [trim, setTrim] = useState(true);
  // States the person chose by hand; naming never overrides them.
  const [touched, setTouched] = useState<Set<Mood>>(() => new Set(initial.pack.images.length ? Object.keys(initial.pack.states) as Mood[] : []));
  // Until the person picks, small frames (almost always pixel art) are drawn crisp instead of blurred.
  const [pixelChosen, setPixelChosen] = useState(initial.pack.images.length > 0);
  const autoPixel = (next: CharacterPack): CharacterPack => {
    if (pixelChosen || !next.images.length) return next;
    const pixelated = next.images.every((image) => image.width / image.grid.columns <= 64 && image.height / image.grid.rows <= 64);
    return pixelated === next.fit.pixelated ? next : { ...next, fit: { ...next.fit, pixelated } };
  };
  const inputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    if (!initial.isNew) {
      void Promise.all(initial.pack.images.map(async (image) => [image.id, await characters.readImage(image.id)] as const))
        .then((entries) => { if (alive.current) setBlobs(new Map(entries)); })
        .catch((reason) => { if (alive.current) setError(errorText(reason)); })
        .finally(() => { if (alive.current) setBusy(false); });
    }
    return () => { alive.current = false; };
  }, [initial, characters.readImage]);
  const change = (update: (current: CharacterPack) => CharacterPack) => { setDirty(true); setPack(update); };
  const close = async () => {
    if (busy) return;
    if (!dirty || await confirmDialog({ title: tr("캐릭터 편집을 닫을까요?"), message: tr("아직 저장하지 않은 그림과 변경 내용이 사라져요."), confirmLabel: tr("편집 닫기") })) onClose();
  };
  const room = CHARACTER_LIMITS.maxPackFrames - frameCount(pack.images);
  const addFileSources = async (fileSources: PackFileSource[]) => {
    if (busy || fileSources.length === 0) return;
    setBusy(true); setError(null);
    try {
      const jsonFiles: File[] = [];
      const placeholders: File[] = [];
      const sourceByPlaceholder = new Map<File, PackFileSource>();
      const readErrors: string[] = [];
      for (const source of fileSources) {
        if (/\.json$/i.test(source.name)) {
          try { jsonFiles.push(await source.read()); } catch (reason) { readErrors.push(formatFileError(source.name, reason)); }
        } else {
          const placeholder = new File([], source.name);
          placeholders.push(placeholder);
          sourceByPlaceholder.set(placeholder, source);
        }
      }
      const { groups, packs, errors } = await groupCharacterFiles([...placeholders, ...jsonFiles]);
      const problems = [...readErrors, ...errors, ...packs.map((file) => tr("{0}: 캐릭터 팩 파일이에요. 편집 창을 닫고 '캐릭터 팩 가져오기'로 넣어 주세요.", file.name))];
      const added: (ImportedCharacterImage & { source: Source })[] = [];
      let frames = frameCount(pack.images);
      let bytes = pack.images.reduce((sum, image) => sum + image.bytes, 0);
      for (const group of groups) {
        const entry = sourceByPlaceholder.get(group.image);
        const displayName = entry?.name ?? group.image.name;
        try {
          const left = CHARACTER_LIMITS.maxPackFrames - frames;
          if (left < 1) throw new Error(tr("캐릭터 하나에는 300장까지 넣을 수 있어요."));
          const imageFile = entry ? await entry.read() : group.image;
          // Long animations are thinned to the room left in this character, keeping their running time.
          const options: CharacterImageOptions = { maxFrames: Math.min(CHARACTER_LIMITS.maxImageFrames, left) };
          // Shrinking is smooth unless the person asked for crisp pixels; small frames are not shrunk at all.
          const pixelated = pixelChosen && pack.fit.pixelated;
          const result = group.atlas
            ? await importCharacterAtlas(imageFile, group.atlas, { ...options, pixelated })
            : await importCharacterImage(imageFile, { ...options, pixelated, trim });
          if (frames + result.image.cells.length > CHARACTER_LIMITS.maxPackFrames) throw new Error(tr("캐릭터 하나에는 300장까지 넣을 수 있어요."));
          if (bytes + result.blob.size > CHARACTER_LIMITS.maxTotalBytes) throw new Error(tr("캐릭터 저장 공간은 30MB까지예요. 더 작은 그림을 넣어 주세요."));
          const size = await characterSourceSize(imageFile);
          frames += result.image.cells.length; bytes += result.blob.size;
          added.push({ ...result, source: { file: imageFile, ...size, trim, options, ...(group.atlas ? { atlas: group.atlas } : {}) } });
        } catch (reason) { problems.push(formatFileError(displayName, reason)); }
      }
      if (!alive.current) return;
      if (added.length) {
        const nextBlobs = new Map(blobs), nextSources = new Map(sources);
        for (const { image, blob, source } of added) { nextBlobs.set(image.id, blob); nextSources.set(image.id, source); }
        const images = [...pack.images, ...added.map(({ image }) => image)];
        const autoName = pack.name.trim() ? pack.name : defaultPackName(added[0].image.sourceName);
        const { pack: linked, assigned } = autoAssign({ ...pack, name: autoName, images, states: pack.images.length ? pack.states : { idle: makeClip(added[0].image) } }, touched);
        setBlobs(nextBlobs); setSources(nextSources); setDirty(true); setPack(autoPixel(linked));
        if (autoName.trim()) setNameError(false);
        const messages = added.flatMap(({ warnings: notes }) => notes);
        // A long still picture is usually a strip of frames; open the cutter so it gets cut before linking.
        const strip = added.find(({ image, source }) => canCut(image, source) && image.grid.columns * image.grid.rows === 1 && source.width !== source.height
          && Math.max(source.width, source.height) % Math.min(source.width, source.height) === 0);
        if (strip) {
          setGridId(strip.image.id);
          messages.push(tr("{0}: 길쭉한 그림이라 여러 칸짜리 시트 같아요. 아래 '시트 자르기'에서 칸을 나눠 주세요. 한 장짜리 그림이면 그대로 두면 돼요.", strip.image.sourceName));
        }
        if (assigned.length) messages.push(linkedText(assigned));
        setWarnings(messages);
      }
      setError(problems.length ? problems.join('\n') : null);
    } catch (reason) { if (alive.current) setError(errorText(reason)); }
    finally { if (alive.current) setBusy(false); }
  };
  const removeImage = (id: string) => {
    change((current) => {
      const images = current.images.filter((image) => image.id !== id);
      const states = { ...current.states };
      for (const value of CHARACTER_MOODS) if (states[value]?.imageId === id) delete states[value];
      if (!states.idle) states.idle = images[0] ? makeClip(images[0]) : freshPack().states.idle;
      return autoPixel({ ...current, images, states });
    });
    setBlobs((current) => { const next = new Map(current); next.delete(id); return next; });
    setSources((current) => { const next = new Map(current); next.delete(id); return next; });
    if (gridId === id) setGridId(null);
  };
  const replaceImage = (before: CharacterImage, image: CharacterImage, blob: Blob, source: Source, messages: string[]) => {
    if (frameCount(pack.images.map((item) => item.id === before.id ? image : item)) > CHARACTER_LIMITS.maxPackFrames) throw new Error(tr("캐릭터 하나에는 300장까지 넣을 수 있어요."));
    change((current) => {
      const states = { ...current.states };
      for (const value of CHARACTER_MOODS) {
        const clip = states[value];
        // Cell numbers mean something new after a recut, so the state starts from the sheet's first motion.
        if (clip?.imageId === before.id) states[value] = { ...clip, imageId: image.id, frames: makeClip(image, value).frames };
      }
      return autoPixel({ ...current, images: current.images.map((item) => item.id === before.id ? image : item), states });
    });
    setBlobs((current) => { const next = new Map(current); next.delete(before.id); next.set(image.id, blob); return next; });
    setSources((current) => { const next = new Map(current); next.delete(before.id); next.set(image.id, source); return next; });
    setGridId(image.id);
    setWarnings(isAuthoredSheet(image) ? [...messages, tr("{0}: {1}줄로 나눴어요. 2단계에서 상태마다 줄을 모션으로 고르세요. 한 모션이 여러 줄로 이어지면 '전체'를 고른 뒤 필요 없는 칸을 빼면 돼요.", image.sourceName, image.grid.rows)] : messages);
  };
  const toggleCell = (image: CharacterImage, cell: number) => {
    const cells = image.cells.includes(cell) ? image.cells.filter((value) => value !== cell) : [...image.cells, cell].sort((a, b) => a - b);
    if (!cells.length) { setError(tr("적어도 한 칸은 골라 주세요.")); return; }
    if (frameCount(pack.images.map((item) => item.id === image.id ? { ...item, cells } : item)) > CHARACTER_LIMITS.maxPackFrames) { setError(tr("캐릭터 하나에는 300장까지 넣을 수 있어요.")); return; }
    setError(null);
    change((current) => {
      const states = { ...current.states };
      for (const value of CHARACTER_MOODS) {
        const clip = states[value];
        if (clip?.imageId !== image.id) continue;
        const frames = clip.frames.filter((frame) => cells.includes(frame));
        states[value] = { ...clip, frames: frames.length ? frames : [cells[0]] };
      }
      return { ...current, states, images: current.images.map((item) => {
        if (item.id !== image.id) return item;
        const motions = item.motions?.map((motion) => ({ ...motion, frames: motion.frames.filter((frame) => cells.includes(frame)) })).filter((motion) => motion.frames.length);
        return { ...item, cells,
          ...(item.durations ? { durations: cells.map((value) => item.durations![item.cells.indexOf(value)] ?? 100) } : {}),
          motions: motions?.length ? motions : undefined };
      }) };
    });
  };
  const setClip = (next: CharacterClip | undefined) => {
    setTouched((current) => new Set(current).add(mood));
    change((current) => {
      const states = { ...current.states };
      if (next) states[mood] = next;
      else if (mood !== 'idle') delete states[mood];
      return { ...current, states };
    });
  };
  const relink = () => {
    const { pack: linked, assigned } = autoAssign(pack);
    if (assigned.length) {
      setDirty(true); setPack(linked);
      setTouched((current) => { const next = new Set(current); assigned.forEach(({ mood: value }) => next.delete(value)); return next; });
      setWarnings([linkedText(assigned)]);
    } else {
      setWarnings([Object.keys(suggestStates(pack)).length
        ? tr("이름에서 찾은 모션이 이미 모두 연결돼 있어요.")
        : tr("이름으로 알아볼 수 있는 모션이 없어요. 파일 · 행 · 태그 이름에 idle, walk, rest, done, 대기, 집중, 휴식, 완료 같은 낱말이 있으면 자동으로 연결돼요.")]);
    }
  };
  const setPixelated = async (pixelated: boolean) => {
    setBusy(true); setError(null); setPixelChosen(true);
    const previous = pack.fit.pixelated;
    change((current) => ({ ...current, fit: { ...current.fit, pixelated } }));
    try {
      const replacements = new Map<string, ImportedCharacterImage>();
      for (const image of pack.images) {
        const source = sources.get(image.id);
        if (!source) continue;
        replacements.set(image.id, source.atlas
          ? await importCharacterAtlas(source.file, source.atlas, { maxFrames: source.options.maxFrames, pixelated })
          : await importCharacterImage(source.file, { ...source.options, trim: source.trim, pixelated }));
      }
      if (!alive.current) return;
      const nextBlobs = new Map(blobs), nextSources = new Map(sources);
      for (const [before, result] of replacements) {
        nextBlobs.delete(before); nextBlobs.set(result.image.id, result.blob);
        nextSources.set(result.image.id, sources.get(before)!); nextSources.delete(before);
      }
      change((current) => {
        const states = { ...current.states };
        for (const value of CHARACTER_MOODS) {
          const clip = states[value], next = clip && replacements.get(clip.imageId);
          if (clip && next) states[value] = { ...clip, imageId: next.image.id };
        }
        return { ...current, states, fit: { ...current.fit, pixelated }, images: current.images.map((image) => {
          const next = replacements.get(image.id)?.image;
          return next ? { ...next, cells: image.cells, ...(image.durations ? { durations: image.durations } : {}) } : image;
        }) };
      });
      setBlobs(nextBlobs); setSources(nextSources);
      setWarnings(Array.from(replacements.values()).flatMap((result) => result.warnings));
    } catch (reason) {
      if (!alive.current) return;
      change((current) => ({ ...current, fit: { ...current.fit, pixelated: previous } }));
      setError(errorText(reason));
    }
    finally { if (alive.current) setBusy(false); }
  };
  const save = async (activate: boolean) => {
    if (!pack.name.trim()) {
      setNameError(true);
      setError(null);
      nameInputRef.current?.scrollIntoView({ block: 'center' });
      nameInputRef.current?.focus();
      return;
    }
    setNameError(false); setError(null); setBusy(true);
    try {
      const next = validateCharacterPack({ ...pack, name: pack.name.trim(), updatedAt: Math.max(pack.updatedAt, Date.now()) });
      if (next.images.some((item) => !blobs.has(item.id))) throw new Error(tr("그림을 모두 읽지 못했어요. 편집 창을 닫고 다시 열어 주세요."));
      const otherBytes = characters.library.packs.filter((item) => item.id !== next.id).reduce((sum, item) => sum + item.images.reduce((bytes, value) => bytes + value.bytes, 0), 0);
      if (otherBytes + next.images.reduce((sum, item) => sum + item.bytes, 0) > CHARACTER_LIMITS.maxLibraryBytes) throw new Error(tr("캐릭터 보관함은 128MB까지예요. 다른 캐릭터를 지우거나 그림을 줄여 주세요."));
      if (await characters.savePack(next, blobs, activate, initial.isNew ? undefined : initial.pack)) onClose();
      else setError(null); // The provider exposes the exact storage/conflict reason below.
    } catch (reason) { setError(errorText(reason)); }
    finally { if (alive.current) setBusy(false); }
  };
  const gridImage = pack.images.find((item) => item.id === gridId);
  return <Dialog title={initial.isNew ? tr("새 캐릭터 만들기") : tr("캐릭터 고치기")} className="character-editor" returnFocus={returnFocus} onClose={() => void close()}>
    <div className="dialog-form">
      <ol className="character-steps" aria-label={tr("캐릭터 만들기 단계")}>{STEPS.map((label, index) => <li key={label}><button type="button" aria-current={step === index ? 'step' : undefined} disabled={busy || (index > 0 && !pack.images.length)} onClick={() => { setStep(index); setError(null); setNameError(false); }}>{index + 1}. {label}</button></li>)}</ol>
      {(error || characters.error) && <p className="character-error" role="alert">{error || characters.error}</p>}
      {warnings.length > 0 && <div className="character-notice" role="status">{warnings.map((message, index) => <p key={`${index}-${message}`}>{message}</p>)}</div>}
      {busy && <p className="muted" role="status">{tr("그림을 처리하는 중이에요…")}</p>}
      <fieldset className="character-editor-fields" disabled={busy}>
        {step === 0 && <>
          <div className="character-drop" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void addFileSources(packFileSources(Array.from(event.dataTransfer.files))); }}>
            <p>{tr("이미 만든 GIF · 스프라이트 시트 · PNG · WebP를 골라 주세요.")}<br />{tr("아틀라스(JSON)는 짝이 되는 그림과 함께 고르면 돼요. 여기로 끌어와도 돼요.")}</p>
            <button type="button" className="btn accent" onClick={() => {
              if (!nativePackPicker) { inputRef.current?.click(); return; }
              setError(null);
              void withNativePackFiles('image', addFileSources).catch((reason) => { if (alive.current) setError(errorText(reason)); });
            }}>{tr("그림 파일 고르기")}</button>
            <input ref={inputRef} type="file" multiple accept="image/png,image/webp,image/gif,application/json,.json" hidden aria-label={tr("캐릭터 그림 파일")} onChange={(event) => {
              const files = Array.from(event.target.files ?? []); event.target.value = ''; void addFileSources(packFileSources(files));
            }} />
            <small>{tr("파일당 8MB · 가로세로 4096px 이하 · 그림당 120장 · 캐릭터당 300장 (남은 ")}{room}{tr("장)")}<br />{tr("긴 움직임은 남은 장수에 맞춰 고르게 줄이고 전체 시간은 유지해요.")}</small>
          </div>
          <label className="character-check"><input type="checkbox" checked={trim} onChange={(event) => setTrim(event.target.checked)} />{tr("새 정지 그림의 투명한 테두리 잘라내기")}</label>
          <div className="character-images">{pack.images.map((item) => <div className="character-image-chip" key={item.id}>
            <ImageThumb blob={blobs.get(item.id)} name={item.sourceName} />
            <div className="character-image-description"><strong>{item.sourceName}</strong>
              <span>{tr("{0} × {1}px · {2} {3}장{4}", item.width, item.height, item.durations ? tr("움직임") : tr("그림"), item.cells.length, item.motions?.length ? tr(" · 모션 {0}개", item.motions.length) : '')}</span>
              <div className="character-buttons">{canCut(item, sources.get(item.id)) && <button type="button" className="text-btn" aria-expanded={gridId === item.id} aria-label={tr("{0} 시트 자르기", item.sourceName)} onClick={() => setGridId(gridId === item.id ? null : item.id)}>{tr("시트 자르기")}</button>}
                <button type="button" className="text-btn" aria-label={tr("{0} 그림 빼기", item.sourceName)} onClick={() => removeImage(item.id)}>{tr("빼기")}</button></div>
            </div>
          </div>)}</div>
          {gridImage && blobs.has(gridImage.id) && <SheetCutter key={gridImage.id} image={gridImage} blob={blobs.get(gridImage.id)!} source={sources.get(gridImage.id)} pixelated={pack.fit.pixelated}
            onBusy={setBusy} onError={setError} onReplace={(next, blob, source, messages) => replaceImage(gridImage, next, blob, source, messages)} onToggle={(cell) => toggleCell(gridImage, cell)} />}
        </>}
        {step === 1 && <StateBoard pack={pack} blobs={blobs} mood={mood} onMood={setMood} onClip={setClip} onAutoAssign={relink} />}
        {step === 2 && <>
          <div className="field">
            <label htmlFor={nameId}>{tr("캐릭터 이름")}</label>
            <input
              ref={nameInputRef}
              id={nameId}
              className="text-input"
              maxLength={60}
              value={pack.name}
              aria-invalid={nameError || undefined}
              placeholder={tr("나만의 캐릭터 이름")}
              onChange={(event) => {
                if (nameError) setNameError(false);
                change((current) => ({ ...current, name: event.target.value }));
              }}
            />
            {nameError && <p role="alert" className="field-error">{tr("캐릭터 이름을 입력해 주세요.")}</p>}
          </div>
          <div className="character-preview-tools"><span>{tr("미리보기 바탕")}</span><div className="seg" role="group" aria-label={tr("캐릭터 미리보기 바탕")}>
            <button type="button" className="seg-btn" aria-pressed={!darkPreview} onClick={() => setDarkPreview(false)}>{tr("라이트")}</button><button type="button" className="seg-btn" aria-pressed={darkPreview} onClick={() => setDarkPreview(true)}>{tr("다크")}</button>
          </div></div>
          <div className={'character-fit-previews' + (darkPreview ? ' dark' : '')}>{[{ label: tr("타이머 링"), size: 120 }, { label: tr("알림"), size: 44 }, { label: tr("미니 막대"), size: 46 }].map((preview) => <figure key={preview.label}>
            <div className="character-preview-frame" style={{ width: preview.size, height: preview.size }}><Character pack={pack} blobs={blobs} mood={mood} size={preview.size} /></div><figcaption>{preview.label}<small>{preview.size}px</small></figcaption>
          </figure>)}</div>
          <Select label={tr("미리보기 상태")} value={mood} options={MOODS} onChange={(value) => setMood(value as Mood)} />
          <Numeric label={tr("그림 크기 (%)")} value={Math.round(pack.fit.scale * 100)} min={50} max={150} onChange={(value) => change((current) => ({ ...current, fit: { ...current.fit, scale: value / 100 } }))} />
          <div className="field-pair"><Numeric label={tr("좌우 위치")} value={pack.fit.offsetX} min={-60} max={60} onChange={(offsetX) => change((current) => ({ ...current, fit: { ...current.fit, offsetX } }))} />
            <Numeric label={tr("위아래 위치")} value={pack.fit.offsetY} min={-60} max={60} onChange={(offsetY) => change((current) => ({ ...current, fit: { ...current.fit, offsetY } }))} /></div>
          <div className="character-checks">{[{ key: 'shadow', label: tr("그림자 켜기") }, { key: 'bounce', label: tr("통통 튀는 움직임") }, { key: 'pixelated', label: tr("도트 그림 선명하게") }].map(({ key, label }) => <label className="character-check" key={key}><input type="checkbox" checked={pack.fit[key as 'shadow' | 'bounce' | 'pixelated']} onChange={(event) => {
            if (key === 'pixelated') void setPixelated(event.target.checked);
            else change((current) => ({ ...current, fit: { ...current.fit, [key]: event.target.checked } }));
          }} />{label}</label>)}</div>
          {!pixelChosen && pack.fit.pixelated && <p className="muted">{tr("프레임이 64px 이하인 도트 그림이라 흐려지지 않게 선명하게 켜 두었어요.")}</p>}
        </>}
      </fieldset>
      <div className="dialog-foot character-editor-foot">
        <button type="button" className="btn" disabled={busy} onClickCapture={focusDialogOpener} onClick={() => step ? setStep(step - 1) : void close()}>{step ? tr("이전") : tr("취소")}</button>
        <span className="spacer" />
        {step < 2 ? <button type="button" className="btn accent" disabled={busy || !pack.images.length} onClick={() => { setStep(step + 1); setError(null); setNameError(false); }}>{tr("다음")}</button> : <>
          <button type="button" className="btn" disabled={busy} onClick={() => void save(false)}>{tr("저장만")}</button>
          <button type="button" className="btn accent" disabled={busy} onClick={() => void save(true)}>{tr("저장하고 쓰기")}</button>
        </>}
      </div>
    </div>
  </Dialog>;
}

function ImageThumb({ blob, name }: { blob?: Blob; name: string }) {
  useLocale();
  const url = useSharedBlobUrl(blob);
  return <div className="character-thumb">{url && <img src={url} alt={name} />}</div>;
}

interface CutDraft { bySize: boolean; columns: number; rows: number; cellWidth: number; cellHeight: number; marginX: number; marginY: number; spacingX: number; spacingY: number }
const cutOptions = (draft: CutDraft): CharacterImageOptions => draft.bySize
  ? { cellWidth: draft.cellWidth, cellHeight: draft.cellHeight, marginX: draft.marginX, marginY: draft.marginY, spacingX: draft.spacingX, spacingY: draft.spacingY }
  : { columns: draft.columns, rows: draft.rows };
function tryLayout(width: number, height: number, options: CharacterImageOptions): { layout?: SheetLayout; problem?: string } {
  try { return { layout: sheetLayout(width, height, options) }; } catch (reason) { return { problem: errorText(reason) }; }
}

function SheetCutter({ image, blob, source, pixelated, onBusy, onError, onReplace, onToggle }: {
  image: CharacterImage; blob: Blob; source?: Source; pixelated: boolean;
  onBusy: (busy: boolean) => void; onError: (error: string | null) => void;
  onReplace: (image: CharacterImage, blob: Blob, source: Source, warnings: string[]) => void; onToggle: (cell: number) => void;
}) {
  useLocale();
  // Without the original file (a saved character), the stored sheet is the best original there is.
  const stored = useMemo(() => new File([blob], image.sourceName, { type: blob.type }), [blob, image.sourceName]);
  const original: Source = source ?? { file: stored, width: image.width, height: image.height, trim: false, options: { columns: image.grid.columns, rows: image.grid.rows } };
  const [applied] = useState<CutDraft>(() => {
    const options = original.options;
    const current = tryLayout(original.width, original.height, options).layout;
    return { bySize: options.cellWidth !== undefined || options.cellHeight !== undefined,
      columns: current?.columns ?? image.grid.columns, rows: current?.rows ?? image.grid.rows,
      cellWidth: current?.cellWidth ?? original.width, cellHeight: current?.cellHeight ?? original.height,
      marginX: options.marginX ?? 0, marginY: options.marginY ?? 0, spacingX: options.spacingX ?? 0, spacingY: options.spacingY ?? 0 };
  });
  const [draft, setDraft] = useState(applied);
  const edit = (patch: Partial<CutDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const { layout, problem } = tryLayout(original.width, original.height, cutOptions(draft));
  const pending = JSON.stringify(cutOptions(draft)) !== JSON.stringify(cutOptions(applied));
  const url = useSharedBlobUrl(original.file);
  const suggestions: { value: string; label: string }[] = [];
  for (let c = 1; c <= CHARACTER_LIMITS.maxImageFrames; c++) {
    const cell = original.width / c; const r = original.height / cell;
    if (Number.isInteger(cell) && Number.isInteger(r) && r >= 1 && c * r <= CHARACTER_LIMITS.maxImageFrames) suggestions.push({ value: `${c}x${r}`, label: tr("{0}열 × {1}행 · {2}장", c, r, c * r) });
  }
  const divide = async () => {
    onBusy(true); onError(null);
    try {
      const options = cutOptions(draft);
      const result = await importCharacterImage(original.file, { ...options, pixelated, trim: false });
      onReplace(result.image, result.blob, { ...original, trim: false, options }, result.warnings);
    } catch (reason) { onError(errorText(reason)); }
    finally { onBusy(false); }
  };
  const place = (area: { x: number; y: number; width: number; height: number }): CSSProperties => ({
    left: `${area.x / original.width * 100}%`, top: `${area.y / original.height * 100}%`,
    width: `${area.width / original.width * 100}%`, height: `${area.height / original.height * 100}%`,
  });
  return <div className="character-grid-editor">
    <h3>{tr("{0} 시트 자르기", image.sourceName)}</h3>
    <p className="muted">{tr("원본 {0} × {1}px. 칸 수로 똑같이 나누거나, 칸 크기 · 바깥 여백 · 칸 사이 간격(px)으로 자르세요. 투명한 빈 칸은 자동으로 빼요.", original.width, original.height)}</p>
    <div className="seg" role="group" aria-label={tr("자르는 방법")}>
      <button type="button" className="seg-btn" aria-pressed={!draft.bySize} onClick={() => edit({ bySize: false })}>{tr("칸 수로")}</button>
      <button type="button" className="seg-btn" aria-pressed={draft.bySize} onClick={() => edit({ bySize: true, ...(layout && !draft.bySize ? { cellWidth: layout.cellWidth, cellHeight: layout.cellHeight } : {}) })}>{tr("칸 크기로")}</button>
    </div>
    {!draft.bySize ? <>
      {suggestions.length > 0 && <Select label={tr("정사각 칸 추천")} value={suggestions.some((item) => item.value === `${draft.columns}x${draft.rows}`) ? `${draft.columns}x${draft.rows}` : ''} options={[{ value: '', label: tr("정사각 칸 조합 고르기") }, ...suggestions]} onChange={(value) => { if (value) { const [columns, rows] = value.split('x').map(Number); edit({ columns, rows }); } }} />}
      <div className="field-pair"><Numeric label={tr("격자 열 수")} value={draft.columns} min={1} max={120} onChange={(columns) => edit({ columns })} /><Numeric label={tr("격자 행 수")} value={draft.rows} min={1} max={120} onChange={(rows) => edit({ rows })} /></div>
    </> : <>
      <div className="field-pair"><Numeric label={tr("칸 너비 (px)")} value={draft.cellWidth} min={1} max={4096} onChange={(cellWidth) => edit({ cellWidth })} /><Numeric label={tr("칸 높이 (px)")} value={draft.cellHeight} min={1} max={4096} onChange={(cellHeight) => edit({ cellHeight })} /></div>
      <div className="field-pair"><Numeric label={tr("왼쪽 여백 (px)")} value={draft.marginX} min={0} max={4096} onChange={(marginX) => edit({ marginX })} /><Numeric label={tr("위 여백 (px)")} value={draft.marginY} min={0} max={4096} onChange={(marginY) => edit({ marginY })} /></div>
      <div className="field-pair"><Numeric label={tr("가로 간격 (px)")} value={draft.spacingX} min={0} max={4096} onChange={(spacingX) => edit({ spacingX })} /><Numeric label={tr("세로 간격 (px)")} value={draft.spacingY} min={0} max={4096} onChange={(spacingY) => edit({ spacingY })} /></div>
    </>}
    <p className={problem ? 'character-error' : 'muted'} aria-live="polite">{layout
      ? tr("{0}열 × {1}행 = {2}칸 · 칸 {3} × {4}px{5}", layout.columns, layout.rows, layout.columns * layout.rows, layout.cellWidth, layout.cellHeight, layout.unusedX || layout.unusedY ? tr(" · 남는 오른쪽 {0}px · 아래 {1}px는 쓰지 않아요", layout.unusedX, layout.unusedY) : '')
      : problem}</p>
    <button type="button" className={'btn' + (pending ? ' accent' : '')} disabled={!layout} onClick={() => void divide()}>{tr("격자 적용")}</button>
    <div className="character-grid-preview" style={{ aspectRatio: `${original.width}/${original.height}` }}>
      {url && <img src={url} alt={tr("자를 원본 그림")} style={{ imageRendering: pixelated ? 'pixelated' : 'auto' }} />}
      {layout && <div className={'character-cells' + (pending ? ' pending' : '')} role="group" aria-label={pending ? tr("적용 전 격자 미리보기") : tr("사용할 격자 칸")}>
        {Array.from({ length: layout.columns * layout.rows }, (_, cell) => pending
          ? <span key={cell} style={place(cellArea(layout, cell))}><span>{cell + 1}</span></span>
          : <button type="button" key={cell} style={place(cellArea(layout, cell))} aria-label={tr("{0}번 칸", cell + 1)} aria-pressed={image.cells.includes(cell)} onClick={() => onToggle(cell)}><span>{cell + 1}</span></button>)}
      </div>}
    </div>
    <p className="muted">{tr("{0}{1}칸 중 {2}칸 선택", pending ? tr("바꾼 격자는 \"격자 적용\"을 눌러야 반영돼요. ") : '', image.grid.columns * image.grid.rows, image.cells.length)}</p>
  </div>;
}
