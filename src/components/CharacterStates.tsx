import { tr, localized } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useId, useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { acquireBlobUrl, releaseBlobUrl } from '../lib/blobUrls';
import {
  CHARACTER_LIMITS, celebrationMs, framePosition, makeClip, motionName, motionsOf, pingPongFrames, rangeFrames, reverseFrames, rowFrames, toggleFrame,
  type CharacterClip, type CharacterImage, type CharacterPack, type ClipAdjust, type Motion,
} from '../state/character';
import type { Mood } from '../state/types';
import { Character } from './Character';
import { NumberField } from './NumberField';
import { Select } from './Select';

export const MOODS: { value: Mood; label: string; when: string }[] = localized([
  { value: 'idle', label: '대기', when: '시작 전, 그리고 따로 정하지 않은 상태 모두' },
  { value: 'focus', label: '집중', when: '타이머가 도는 동안 (집중 · 스톱워치 · 타이머)' },
  { value: 'rest', label: '휴식', when: '뽀모도로 휴식이 도는 동안' },
  { value: 'paused', label: '멈춤', when: '타이머를 잠시 멈췄을 때, 확인 창' },
  { value: 'cheer', label: '완료', when: '집중 · 타이머가 끝난 순간 (링 · 미니 막대 · 알림)' },
  { value: 'sleepy', label: '빈 화면', when: '기록이 비어 있는 화면' },
]);
export const moodLabel = (mood: Mood) => MOODS.find((item) => item.value === mood)!.label;
const sameFrames = (a: number[], b: number[]) => a.length === b.length && a.every((frame, index) => frame === b[index]);

/** One object URL per blob shared by every thumbnail and preview that shows it. */
export function useSharedBlobUrl(blob?: Blob): string {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!blob) { setUrl(''); return; }
    setUrl(acquireBlobUrl(blob));
    return () => releaseBlobUrl(blob);
  }, [blob]);
  return url;
}

export function Numeric({ label, value, min, max, disabled, onChange }: { label: string; value: number; min: number; max: number; disabled?: boolean; onChange: (value: number) => void }) {
  useLocale();
  const id = useId();
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return <div className="field"><label htmlFor={id}>{label}</label><NumberField id={id} label={label} value={text} min={min} max={max} disabled={disabled} onChange={(next) => {
    setText(next); const number = Number(next);
    if (next !== '' && Number.isInteger(number) && number >= min && number <= max) onChange(number);
  }} onBlur={() => setText(String(value))} /></div>;
}

/** How a state's clip reads in one line: which motion, how many frames, how fast, how often. */
export function clipSummary(pack: CharacterPack, clip: CharacterClip): string {
  const image = pack.images.find((item) => item.id === clip.imageId);
  if (!image) return '';
  const motion = motionsOf(image).find((item) => sameFrames(item.frames, clip.frames));
  const name = motion?.name ?? tr("{0} 고른 칸", motionName(image.sourceName));
  if (clip.frames.length < 2) return tr("{0} · 정지 그림", name);
  const speed = clip.fps ? `${clip.fps}fps` : image.durations ? tr("원본 시간") : '8fps';
  return tr("{0} · {1}장 · {2} · {3}", name, clip.frames.length, speed, clip.loop ? tr("반복") : tr("한 번"));
}

export function StateBoard({ pack, blobs, mood, onMood, onClip, onAutoAssign }: {
  pack: CharacterPack; blobs: Map<string, Blob>; mood: Mood;
  onMood: (mood: Mood) => void; onClip: (clip: CharacterClip | undefined) => void; onAutoAssign: () => void;
}) {
  useLocale();
  const tabId = useId();
  const [replay, setReplay] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const clip = pack.states[mood];
  const image = pack.images.find((item) => item.id === clip?.imageId);
  const label = moodLabel(mood);
  const tabKeys = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % MOODS.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index + MOODS.length - 1) % MOODS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = MOODS.length - 1;
    else return;
    event.preventDefault(); onMood(MOODS[next].value); setNote(null);
    document.getElementById(`${tabId}-${MOODS[next].value}`)?.focus();
  };
  const setFrames = (frames: number[]) => {
    if (!clip) return;
    if (!frames.length) { setNote(tr("적어도 한 칸은 남겨 주세요.")); return; }
    setNote(null); onClip({ ...clip, frames });
  };
  const setAdjust = (patch: Partial<ClipAdjust>) => {
    if (!clip) return;
    const adjust = { scale: 1, offsetX: 0, offsetY: 0, ...clip.adjust, ...patch };
    onClip({ ...clip, adjust: adjust.scale === 1 && adjust.offsetX === 0 && adjust.offsetY === 0 ? undefined : adjust });
  };
  const seconds = Math.round(celebrationMs(pack) / 100) / 10;
  return <>
    <p className="muted">{tr("상태마다 이미 만든 모션을 골라 연결하세요. 고른 모션은 그 상태에서 그대로 재생되고, 정하지 않은 상태는 대기 모션을 써요.")}</p>
    <div className="character-buttons"><button type="button" className="btn small" onClick={() => { setNote(null); onAutoAssign(); }}>{tr("이름으로 다시 연결")}</button></div>
    <div className="character-moods" role="tablist" aria-label={tr("캐릭터 상태")}>{MOODS.map((item, index) => {
      const own = pack.states[item.value];
      return <button type="button" key={item.value} id={`${tabId}-${item.value}`} role="tab" aria-selected={mood === item.value} aria-controls={`${tabId}-panel`}
        tabIndex={mood === item.value ? 0 : -1} onKeyDown={(event) => tabKeys(event, index)} onClick={() => { onMood(item.value); setNote(null); }}>
        <span className="character-mood-preview"><Character pack={pack} blobs={blobs} mood={item.value} size={48} /></span>
        <span className="character-mood-text">
          <strong>{item.label}</strong><small>{item.when}</small>
          <span className={'character-mood-summary' + (own ? ' assigned' : '')}>{own ? clipSummary(pack, own) : tr("대기 모션 사용")}</span>
        </span>
      </button>;
    })}</div>
    <div role="tabpanel" id={`${tabId}-panel`} aria-labelledby={`${tabId}-${mood}`} className="character-state-panel">
      <div className="character-state-head">
        <div className="character-state-preview">
          <Character pack={pack} blobs={blobs} mood={mood} size={120} replay={replay} />
          <button type="button" className="text-btn" onClick={() => setReplay((count) => count + 1)}>{tr("처음부터 재생")}</button>
        </div>
        <div className="character-state-text">
          <h3>{tr("{0} 모션", label)}</h3>
          <p className="muted">{tr("보이는 때: {0}", MOODS.find((item) => item.value === mood)!.when)}</p>
          <p className={'character-mood-summary' + (clip ? ' assigned' : '')}>{clip ? clipSummary(pack, clip) : tr("따로 정하지 않아 대기 모션을 그대로 써요.")}</p>
        </div>
      </div>
      <MotionGallery pack={pack} blobs={blobs} mood={mood} clip={clip} onPick={(picked, motion) => {
        setNote(null);
        // A new motion starts from its own timing; the state's size adjustment stays with the state.
        onClip({ ...makeClip(picked, mood, motion.frames), ...(clip?.adjust ? { adjust: clip.adjust } : {}) });
      }} onInherit={() => { setNote(null); onClip(undefined); }} />
      {clip && image && <>
        {image.cells.length > 1 && <FrameStrip image={image} blob={blobs.get(image.id)} clip={clip} pixelated={pack.fit.pixelated} onFrames={setFrames} />}
        {note && <p className="character-error" role="alert">{note}</p>}
        {clip.frames.length > 1 && <div className="character-speed">
          {image.durations && <label className="character-check"><input type="checkbox" checked={clip.fps === 0} onChange={(event) => onClip({ ...clip, fps: event.target.checked ? 0 : 8 })} />{tr("원본 시간 유지")}</label>}
          <Numeric label={tr("초당 프레임")} value={clip.fps || 8} min={1} max={30} disabled={clip.fps === 0 && !!image.durations} onChange={(fps) => onClip({ ...clip, fps })} />
          <label className="character-check"><input type="checkbox" checked={clip.loop} onChange={(event) => onClip({ ...clip, loop: event.target.checked })} />{tr("반복 재생")}</label>
        </div>}
        {mood === 'cheer' && <p className="muted">{tr("끝난 순간 링 · 미니 막대에서 {0}초 동안 보여요.{1}", seconds, clip.loop ? tr(" '반복 재생'을 끄면 모션을 한 번 끝까지 보여 준 뒤 원래 상태로 돌아가요.") : '')}</p>}
        <details className="character-adjust">
          <summary>{tr("이 상태만 크기 · 위치 보정{0}", clip.adjust ? tr(" · 적용 중") : '')}</summary>
          <p className="muted">{tr("전체 맞추기(3단계) 위에 더해져요. 모션마다 그림 크기가 다를 때 쓰세요.")}</p>
          <Numeric label={tr("이 상태 크기 (%)")} value={Math.round((clip.adjust?.scale ?? 1) * 100)} min={50} max={150} onChange={(value) => setAdjust({ scale: value / 100 })} />
          <div className="field-pair">
            <Numeric label={tr("이 상태 좌우")} value={clip.adjust?.offsetX ?? 0} min={-60} max={60} onChange={(offsetX) => setAdjust({ offsetX })} />
            <Numeric label={tr("이 상태 위아래")} value={clip.adjust?.offsetY ?? 0} min={-60} max={60} onChange={(offsetY) => setAdjust({ offsetY })} />
          </div>
          {clip.adjust && <button type="button" className="text-btn" onClick={() => onClip({ ...clip, adjust: undefined })}>{tr("보정 없애기")}</button>}
        </details>
      </>}
    </div>
  </>;
}

function MotionGallery({ pack, blobs, mood, clip, onPick, onInherit }: {
  pack: CharacterPack; blobs: Map<string, Blob>; mood: Mood; clip?: CharacterClip;
  onPick: (image: CharacterImage, motion: Motion) => void; onInherit: () => void;
}) {
  useLocale();
  const several = pack.images.length > 1;
  return <div className="character-gallery" role="group" aria-label={tr("{0} 모션 고르기", moodLabel(mood))}>
    {mood !== 'idle' && <button type="button" className="character-motion-card" aria-pressed={!clip} onClick={onInherit}>
      <span className="character-motion-preview"><Character pack={pack} blobs={blobs} mood="idle" size={52} /></span>
      <span className="character-motion-text"><strong>{tr("대기 모션 그대로")}</strong><small>{tr("따로 정하지 않아요")}</small></span>
    </button>}
    {pack.images.map((image, index) => motionsOf(image).map((motion) => <MotionCard key={`${image.id}:${motion.frames.join(',')}`}
      pack={pack} blobs={blobs} image={image} motion={motion} source={several ? `${index + 1}. ${image.sourceName}` : undefined}
      chosen={!!clip && clip.imageId === image.id && sameFrames(clip.frames, motion.frames)} onPick={() => onPick(image, motion)} />))}
  </div>;
}

function MotionCard({ pack, blobs, image, motion, source, chosen, onPick }: {
  pack: CharacterPack; blobs: Map<string, Blob>; image: CharacterImage; motion: Motion; source?: string; chosen: boolean; onPick: () => void;
}) {
  useLocale();
  const key = motion.frames.join(',');
  // A stable one-state pack, so the card keeps animating while other parts of the pack change.
  const { id, name, createdAt, updatedAt, images, fit } = pack;
  const preview = useMemo<CharacterPack>(() => ({ id, name, createdAt, updatedAt, images, fit,
    states: { idle: { ...makeClip(image, 'idle', key.split(',').map(Number)), loop: true } } }), [id, name, createdAt, updatedAt, images, fit, image, key]);
  return <button type="button" className="character-motion-card" aria-pressed={chosen} onClick={onPick}>
    <span className="character-motion-preview"><Character pack={preview} blobs={blobs} size={52} /></span>
    <span className="character-motion-text"><strong>{motion.name}</strong><small>{tr("{0}장{1}{2}", motion.frames.length, image.durations ? tr(" · 원본 시간") : '', source ? ` · ${source}` : '')}</small></span>
  </button>;
}

function CellThumb({ url, image, cell, pixelated }: { url: string; image: CharacterImage; cell: number; pixelated: boolean }) {
  useLocale();
  const position = framePosition(image, cell);
  const width = image.width / image.grid.columns, height = image.height / image.grid.rows;
  const style: CSSProperties = {
    aspectRatio: `${width} / ${height}`, backgroundImage: url ? `url("${url}")` : undefined,
    backgroundSize: `${image.grid.columns * 100}% ${image.grid.rows * 100}%`, backgroundPosition: `${position.x}% ${position.y}%`,
    imageRendering: pixelated ? 'pixelated' : 'auto',
  };
  return <span className="character-cell-thumb" style={style} aria-hidden="true" />;
}

function FrameStrip({ image, blob, clip, pixelated, onFrames }: {
  image: CharacterImage; blob?: Blob; clip: CharacterClip; pixelated: boolean; onFrames: (frames: number[]) => void;
}) {
  useLocale();
  const url = useSharedBlobUrl(blob);
  const cells = [...image.cells].sort((a, b) => a - b);
  const rows = [...new Set(cells.map((cell) => Math.floor(cell / image.grid.columns)))];
  const first = clip.frames[0], last = clip.frames[clip.frames.length - 1];
  // Going there and back nearly doubles the frames; past the limit the state could not be saved.
  const bounce = pingPongFrames(clip.frames);
  const bounceFits = bounce.length <= CHARACTER_LIMITS.maxImageFrames;
  return <div className="character-frames">
    <p className="muted">{tr("칸 번호는 1단계 격자의 번호와 같아요. 눌러서 넣고 빼면 아래 순서대로 재생해요.")}</p>
    <div className="character-frame-strip" role="group" aria-label={tr("재생할 칸")}>{cells.map((cell) => {
      const order = clip.frames.indexOf(cell);
      return <button type="button" key={cell} aria-label={tr("{0}번 칸", cell + 1)} aria-pressed={order >= 0} onClick={() => onFrames(toggleFrame(clip.frames, cell))}>
        <CellThumb url={url} image={image} cell={cell} pixelated={pixelated} />
        <span className="character-cell-number">{cell + 1}</span>
      </button>;
    })}</div>
    <p className="character-order">{tr("재생 순서: ")}{clip.frames.map((cell) => cell + 1).join(' → ')} <small>{tr("({0}장)", clip.frames.length)}</small></p>
    <div className="character-buttons">
      {rows.length > 1 && <Select label={tr("한 행 전체 고르기")} value="" onChange={(value) => { if (value) onFrames(rowFrames(image, Number(value))); }}
        options={[{ value: '', label: tr("한 행 전체 고르기") }, ...rows.map((row) => ({ value: String(row), label: tr("{0}행 ({1}장)", row + 1, rowFrames(image, row).length) }))]} />}
      <button type="button" className="btn small" onClick={() => onFrames(cells)}>{tr("모든 칸")}</button>
      <button type="button" className="btn small" onClick={() => onFrames(reverseFrames(clip.frames))}>{tr("거꾸로")}</button>
      <button type="button" className="btn small" disabled={clip.frames.length < 3 || !bounceFits} onClick={() => onFrames(bounce)}>{tr("왕복")}</button>
    </div>
    {!bounceFits && <p className="muted">{tr("왕복하면 {0}장이 되어 한 상태의 한도 {1}장을 넘어요. 칸을 {2}장 이하로 줄이면 쓸 수 있어요.", bounce.length, CHARACTER_LIMITS.maxImageFrames, CHARACTER_LIMITS.maxImageFrames / 2 + 1)}</p>}
    <div className="field-pair">
      <Numeric label={tr("첫 칸")} value={first + 1} min={cells[0] + 1} max={cells[cells.length - 1] + 1} onChange={(value) => onFrames(rangeFrames(image, value - 1, last))} />
      <Numeric label={tr("마지막 칸")} value={last + 1} min={cells[0] + 1} max={cells[cells.length - 1] + 1} onChange={(value) => onFrames(rangeFrames(image, first, value - 1))} />
    </div>
  </div>;
}
