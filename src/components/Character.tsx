import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { acquireBlobUrl, decodeBlobUrl, releaseBlobUrl } from '../lib/blobUrls';
import { characterClock } from '../lib/characterClock';
import { celebrationOf, subscribeCelebrations, timerSignature } from '../state/celebration';
import { celebrationMs, clipFor, clipTimeline, framePosition, timelineFrame, type CharacterClip, type CharacterImage, type CharacterPack } from '../state/character';
import { decodeImage, useOptionalCharacters } from '../state/characters';
import type { Mood, Timer } from '../state/types';
import { Molly, moodOf } from './Molly';
import { usePanels } from './PanelOptions';
import './Character.css';

/**
 * The timer's mood. Right after a focus session, countdown or flow goal finishes, the timer's own
 * character plays its completion motion: once through for a play-once clip, or a few seconds for a loop.
 */
export function useTimerMood(timer: Timer): Mood {
  const celebration = useSyncExternalStore(subscribeCelebrations, () => celebrationOf(timer.id));
  const context = useOptionalCharacters();
  const [panels] = usePanels();
  const pack = panels.character ? context?.library.packs.find((item) => item.id === context.library.activeId) : undefined;
  const length = celebrationMs(pack);
  const [, wake] = useState(0);
  const live = celebration && celebration.signature === timerSignature(timer) ? celebration.at + length : 0;
  useEffect(() => {
    const left = live - Date.now();
    if (left <= 0) return;
    const id = window.setTimeout(() => wake((count) => count + 1), left + 16);
    return () => window.clearTimeout(id);
  }, [live]);
  return live > Date.now() ? 'cheer' : moodOf(timer);
}

/** The character beside a timer, following its state and celebrating when it finishes. */
export function TimerCharacter({ timer, size, className }: { timer: Timer; size?: number; className?: string }) {
  return <Character mood={useTimerMood(timer)} size={size} className={className} />;
}

interface Props {
  mood?: Mood; size?: number; className?: string; pack?: CharacterPack; blobs?: Map<string, Blob>;
  /** App identity remains visible when decorative timer characters are hidden. */
  alwaysVisible?: boolean;
  /** Changing this number plays the motion again from its first frame. */
  replay?: number;
}

export function Character({ mood = 'idle', size = 96, className, pack: preview, blobs, replay = 0, alwaysVisible = false }: Props) {
  const context = useOptionalCharacters();
  const [panels] = usePanels();
  const selected = preview ?? (panels.character || alwaysVisible ? context?.library.packs.find((pack) => pack.id === context.library.activeId) : undefined);
  const clip = selected ? clipFor(selected, mood) : null;
  const image = selected?.images.find((item) => item.id === clip?.imageId);
  const imageUrl = context?.imageUrl;
  const cachedUrl = image && !blobs?.has(image.id) ? context?.peekUrl(image) : undefined;
  const [loaded, setLoaded] = useState<{ image: CharacterImage; clip: CharacterClip; url: string } | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  const sprite = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let disposed = false;
    let shared: Blob | null = null;
    if (!image || !clip) { setLoaded(null); return; }
    if (cachedUrl) { setLoaded({ image, clip, url: cachedUrl }); setFailedId(null); return; }
    // Keep showing the previous drawing until the next one is decoded, so Molly never flashes in between.
    void (async () => {
      const blob = blobs?.get(image.id);
      let url: string | undefined;
      if (blob) {
        // Editor previews show the same unsaved picture many times; share one URL and one decode.
        shared = blob; url = acquireBlobUrl(blob);
        await decodeBlobUrl(blob, (value) => decodeImage(value, image));
      } else url = await imageUrl?.(image);
      if (!url || disposed) return;
      setLoaded({ image, clip, url }); setFailedId(null);
    })().catch(() => { if (!disposed) { setLoaded(null); setFailedId(image.id); } });
    return () => { disposed = true; if (shared) releaseBlobUrl(shared); };
  }, [image, clip, cachedUrl, imageUrl, blobs]);

  // Draw the current mood straight from the cache when possible; otherwise the last drawing stays up.
  const view = image && clip && cachedUrl ? { image, clip, url: cachedUrl } : loaded;
  const drawn = view?.image;
  const drawnClip = view?.clip;
  const ready = !!view;
  useEffect(() => {
    if (!ready || !drawn || !drawnClip || !root.current || !sprite.current) return;
    const image = drawn;
    const timeline = clipTimeline(drawnClip, image);
    const element = root.current;
    const drawing = sprite.current;
    let previous = -1;
    return characterClock.subscribe(element, (elapsed, moving) => {
      const { cell, next } = timelineFrame(timeline, moving ? elapsed : 0);
      if (cell !== previous) {
        const position = framePosition(image, cell);
        drawing.style.backgroundPosition = `${position.x}% ${position.y}%`;
        element.dataset.frame = String(cell);
        previous = cell;
      }
      return moving && next !== null ? next : false;
    });
  }, [ready, drawn, drawnClip, view?.url, mood, replay]);

  const sizing = { '--character-size': `${size}px` } as CSSProperties;
  if (!panels.character && !preview && !alwaysVisible) return null;
  const classes = `molly character${className ? ` ${className}` : ''}`;
  const waiting = selected ? !!image && failedId !== image.id : context?.loading;
  if (!selected || !view) {
    // While the custom character (or the library itself) is still loading, hold its space empty instead of showing Molly.
    if (waiting) return <span className={classes} style={sizing} aria-hidden="true" data-character-loading="" />;
    return <Molly mood={mood} size={size} className={className} variant={context?.builtinId} />;
  }
  const { image: shownImage, clip: shownClip, url } = view;
  // The state's own adjustment sits on top of the whole character's fit.
  const adjust = shownClip.adjust;
  const scale = selected.fit.scale * (adjust?.scale ?? 1);
  const offsetX = selected.fit.offsetX + (adjust?.offsetX ?? 0), offsetY = selected.fit.offsetY + (adjust?.offsetY ?? 0);
  const width = shownImage.width / shownImage.grid.columns;
  const height = shownImage.height / shownImage.grid.rows;
  const frameWidth = 92 * width / Math.max(width, height) * scale;
  const frameHeight = 92 * height / Math.max(width, height) * scale;
  const position = framePosition(shownImage, shownClip.frames[0]);
  const fit: CSSProperties = {
    width: `${frameWidth / 1.2}%`, height: `${frameHeight / 1.2}%`,
    left: `${((120 - frameWidth) / 2 + offsetX) / 1.2}%`,
    top: `${((120 - frameHeight) / 2 + offsetY) / 1.2}%`,
    backgroundImage: `url("${url}")`, backgroundSize: `${shownImage.grid.columns * 100}% ${shownImage.grid.rows * 100}%`,
    backgroundPosition: `${position.x}% ${position.y}%`, imageRendering: selected.fit.pixelated ? 'pixelated' : 'auto',
  };
  return <span ref={root} className={classes}
    style={sizing} aria-hidden="true" data-character-id={selected.id} data-image-id={shownImage.id} data-mood={mood} data-frame={shownClip.frames[0]}>
    {selected.fit.shadow && <span className="character-shadow" />}
    <span className={`character-motion${selected.fit.bounce ? ' bounce' : ''}`}><span ref={sprite} className="character-sprite" style={fit} /></span>
  </span>;
}
