import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useSounds } from '../state/sounds';
import {
  COMPLETION_SOUNDS,
  SOUND_EVENTS,
  SOUND_LIMITS,
  clampDurationDisplay,
  isValidCueRange,
  libraryBytes,
  packBytes,
  soundId,
  validateSoundPack,
  type SoundClip,
  type SoundCue,
  type SoundEvent,
  type SoundPack,
} from '../state/sound-pack';
import {
  createSoundDecoder,
  exportSoundPack,
  importSoundFile,
  importSoundPack,
  safeSoundExportName,
} from '../lib/soundImport';
import { createSoundPlayer } from '../lib/soundPlayer';
import { confirmDialog } from '../lib/confirm';
import { focusDialogOpener } from '../lib/dialogFocus';
import { nativePackPicker, packFileSources, withNativePackFiles, type PackFileSource } from '../lib/packPicker';
import { chime, playBuiltinCue, stopChime } from '../lib/sound';
import { Dialog } from './DialogFrame';
import { Select } from './Select';
import './SoundSettings.css';

const messageOf = (e: unknown) => e instanceof Error ? e.message : String(e);
const seconds = (n: number) => tr("{0}초", Number(n.toFixed(2)));
const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
const linkedCuesCount = (pack: SoundPack) => Object.values(pack.cues).filter(c => c.clipId !== 'silent').length;

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

function formatSecInput(value: number): string {
  if (!Number.isFinite(value)) return '';
  return String(Math.floor(value * 1000 + 1e-9) / 1000);
}

function download(pack: SoundPack) {
  const url = URL.createObjectURL(exportSoundPack(pack));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeSoundExportName(pack.name);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

interface EditorState {
  pack: SoundPack;
  original?: SoundPack;
  initialDirty?: boolean;
}

export function SoundSettings({ children }: { children?: ReactNode }) {
  useLocale();
  const sounds = useSounds(), { library, loading, saving } = sounds;
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [volume, setVolume] = useState(library.volume);
  const committedVolumeRef = useRef(library.volume);
  const libraryVolumeRef = useRef(library.volume);
  libraryVolumeRef.current = library.volume;
  const aliveRef = useRef(true);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  useEffect(() => {
    setVolume(library.volume);
    committedVolumeRef.current = library.volume;
  }, [library.volume]);

  const active = library.packs.find(p => p.id === library.activeId);
  const usedBytes = libraryBytes(library);
  const busy = loading || saving || importing;
  const showPackList = library.packs.length > 1 || (library.packs.length > 0 && !active);

  const commitVolume = (nextVolume: number) => {
    if (nextVolume === committedVolumeRef.current) return;
    committedVolumeRef.current = nextVolume;
    void sounds.update(v => ({ ...v, volume: nextVolume })).then(ok => {
      if (!ok && aliveRef.current) {
        const rollback = libraryVolumeRef.current;
        committedVolumeRef.current = rollback;
        setVolume(rollback);
        sounds.setLiveVolume(rollback);
      }
    });
  };

  const handleExport = (pack: SoundPack) => {
    setError(null);
    try { download(pack); } catch (e) { setError(messageOf(e)); }
  };

  const handleDelete = async (pack: SoundPack) => {
    const isActive = library.activeId === pack.id;
    const confirmed = await confirmDialog({
      title: tr("'{0}' 사운드팩을 지울까요?", pack.name),
      message: isActive
        ? tr("이 기기에 저장한 소리와 재생 연결이 지워지고 기본 알림음으로 돌아가요.")
        : tr("이 기기에 저장한 소리와 재생 연결이 모두 지워져요."),
      confirmLabel: tr("지우기"),
      tone: 'danger',
    });
    if (!confirmed) return;
    setError(null);
    await sounds.update(v => ({
      ...v,
      activeId: v.activeId === pack.id ? null : v.activeId,
      packs: v.packs.filter(p => p.id !== pack.id),
    }));
  };

  const handleImportedPack = (imported: SoundPack) => {
    if (usedBytes + packBytes(imported) > SOUND_LIMITS.libraryBytes) {
      throw new Error(tr("사운드 전체 크기는 60MB 이하여야 해요."));
    }
    setEditor({ pack: imported, initialDirty: true });
  };

  return <section className="panel sound-settings" aria-labelledby="sound-settings-title">
    <h2 id="sound-settings-title">{tr("사운드")}</h2>
    {children && <div className="settings-stack">
      <div className="settings-section-head"><h3>{tr("기본 소리")}</h3></div>
      {children}
    </div>}
    <div className="settings-section-head sound-pack-head">
      <h3>{tr("사운드팩")}</h3>
      <p className="muted">{tr("원하는 소리를 모아 사운드팩을 만들고, 재생할 순간과 구간을 골라 주세요. 일반·미니 모드에 함께 적용돼요.")}</p>
    </div>
    {(error || sounds.error) && <p role="alert" className="sound-error">{error || sounds.error}</p>}
    {loading && <p role="status">{tr("사운드를 불러오는 중이에요…")}</p>}
    {sounds.eventPlaying && <div className="field-row sound-playing-bar">
      <span role="status">{tr("알림음이 재생 중이에요")}</span>
      <button className="btn small" onClick={() => sounds.stopEvent()}>{tr("재생 중지")}</button>
    </div>}
    <div className="field-row"><span id="sound-enabled-label">{tr("사운드팩 재생")}</span><button className="toggle" role="switch" aria-labelledby="sound-enabled-label" aria-checked={library.enabled} disabled={busy}
      onClick={() => void sounds.update(v => ({ ...v, enabled: !v.enabled }))}><span /></button></div>
    {!library.enabled && <p className="muted" role="status">{tr("끄면 기본 알림음을 포함한 타이머 소리가 나지 않아요.")}</p>}
    <label className="field range-field"><span className="range-head"><span>{tr("사운드팩 음량")}</span><b>{Math.round(volume * 100)}%</b></span>
      <input type="range" className="cute-range" min="0" max="1" step="0.05" value={volume} disabled={loading || importing}
        aria-valuetext={tr("{0}%", Math.round(volume * 100))}
        style={{ '--fill': `${volume * 100}%` } as CSSProperties}
        onChange={e => {
          const next = Number(e.target.value);
          setVolume(next);
          sounds.setLiveVolume(next);
        }}
        onPointerUp={() => commitVolume(volume)}
        onKeyUp={() => commitVolume(volume)}
        onBlur={() => commitVolume(volume)} />
    </label>
    <div className="field"><label htmlFor="active-sound-pack">{tr("사용할 사운드팩")}</label><Select id="active-sound-pack" value={library.activeId ?? 'default'} disabled={busy}
      options={[{ value: 'default', label: tr("기본 알림음") }, ...library.packs.map(p => ({ value: p.id, label: p.name }))]}
      onChange={id => void sounds.update(v => ({ ...v, activeId: id === 'default' ? null : id }))} /></div>
    {active && <div className="sound-pack-summary">
      <div className="sound-pack-summary-meta">
        <span>{tr("{0}개 소리 · {1}개 상황 연결", active.clips.length, linkedCuesCount(active))}</span>
        <span className="muted">{formatBytes(packBytes(active))}</span>
      </div>
      <div className="btn-row">
        <button className="btn small" disabled={busy} onClickCapture={focusDialogOpener} onClick={() => setEditor({ pack: structuredClone(active), original: active })}>{tr("사운드팩 편집")}</button>
        <button className="btn small" disabled={busy} onClick={() => handleExport(active)}>{tr("사운드팩 내보내기")}</button>
        <button className="text-btn danger" disabled={busy} onClickCapture={focusDialogOpener} onClick={() => void handleDelete(active)}>{tr("사운드팩 삭제")}</button>
      </div>
    </div>}
    {showPackList && <div className="sound-pack-list" role="group" aria-label={tr("저장된 사운드팩")}>
      <div className="sound-pack-list-head">
        <span>{tr("저장된 사운드팩")}</span>
      </div>
      {library.packs.map(pack => {
        const isCurrent = pack.id === library.activeId;
        return <div className="sound-pack-item" key={pack.id} data-active={isCurrent || undefined}>
          <div className="sound-pack-item-head">
            <strong title={pack.name}>{pack.name}</strong>
            {isCurrent && <span className="sound-pack-badge">{tr("사용 중")}</span>}
          </div>
          <span className="muted sound-pack-item-meta">
            {tr("{0}개 소리 · {1}개 상황 연결", pack.clips.length, linkedCuesCount(pack))} · {formatBytes(packBytes(pack))}
          </span>
          <div className="sound-pack-item-actions">
            {!isCurrent && <button className="text-btn" disabled={busy} aria-label={tr("{0} 사운드팩 사용", pack.name)}
              onClick={() => void sounds.update(v => ({ ...v, activeId: pack.id }))}>{tr("사용")}</button>}
            <button className="text-btn" disabled={busy} aria-label={tr("{0} 사운드팩 편집", pack.name)} onClickCapture={focusDialogOpener}
              onClick={() => setEditor({ pack: structuredClone(pack), original: pack })}>{tr("편집")}</button>
            <button className="text-btn" disabled={busy} aria-label={tr("{0} 사운드팩 내보내기", pack.name)}
              onClick={() => handleExport(pack)}>{tr("내보내기")}</button>
            <button className="text-btn danger" disabled={busy} aria-label={tr("{0} 사운드팩 삭제", pack.name)} onClickCapture={focusDialogOpener}
              onClick={() => void handleDelete(pack)}>{tr("삭제")}</button>
          </div>
        </div>;
      })}
    </div>}
    <div className="btn-row">
      <button className="btn" disabled={busy || library.packs.length >= SOUND_LIMITS.packs} onClickCapture={focusDialogOpener}
        onClick={() => { setError(null); setEditor({ pack: { id: soundId(), name: tr("새 사운드팩"), clips: [], cues: {} } }); }}>{tr("새 사운드팩 만들기")}</button>
      <button className="btn" disabled={busy || library.packs.length >= SOUND_LIMITS.packs} onClickCapture={focusDialogOpener} onClick={() => {
        if (!nativePackPicker) { fileRef.current?.click(); return; }
        setImporting(true); setError(null);
        void withNativePackFiles('sound', async files => { handleImportedPack(await importSoundPack(await files[0].read())); })
          .catch(err => setError(messageOf(err))).finally(() => setImporting(false));
      }}>{tr("사운드팩 가져오기")}</button>
      <input type="file" accept="application/json,.json" aria-label={tr("사운드팩 파일")} hidden ref={fileRef} onChange={async e => {
        const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
        setImporting(true); setError(null);
        try { handleImportedPack(await importSoundPack(file)); } catch (err) { setError(messageOf(err)); } finally { setImporting(false); }
      }} />
    </div>
    <p className="muted sound-usage">
      {tr("{0}/{1}팩 · {2}MB / {3}MB", library.packs.length, SOUND_LIMITS.packs, megabytes(usedBytes), megabytes(SOUND_LIMITS.libraryBytes))}
    </p>
    {importing && <p role="status">{tr("사운드팩의 소리를 확인하고 있어요…")}</p>}
    <p className="muted">{tr("완료 소리는 ‘끝날 때 소리’ 설정도 따라요. 집중 중 반복 소리를 연결하면 기존 집중 배경 소리 대신 재생해요.")}</p>
    <p className="muted">{tr("사운드팩은 이 기기에 보관하며 기록 백업·동기화에는 포함되지 않아요. 다른 기기로 옮길 때는 사운드팩을 내보내 주세요.")}</p>
    {sounds.error && <button className="btn" disabled={busy} onClick={() => void sounds.reload()}>{tr("사운드 다시 불러오기")}</button>}
    {editor && <SoundEditor initial={editor.pack} original={editor.original} initialDirty={editor.initialDirty} onClose={() => setEditor(null)} />}
  </section>;
}

function SecondsInput({
  value,
  ariaLabel,
  disabled,
  onChange,
}: {
  value: number;
  ariaLabel: string;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(() => formatSecInput(value));
  const lastCommittedRef = useRef(value);

  useEffect(() => {
    if (lastCommittedRef.current !== value) {
      lastCommittedRef.current = value;
      setText(formatSecInput(value));
    }
  }, [value]);

  return <input
    className="text-input"
    type="text"
    inputMode="decimal"
    autoComplete="off"
    aria-label={ariaLabel}
    value={text}
    disabled={disabled}
    onChange={e => {
      const raw = e.target.value;
      setText(raw);
      const trimmed = raw.trim();
      if (trimmed === '' || trimmed === '.' || trimmed === '-' || /\.$/.test(trimmed)) return;
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        lastCommittedRef.current = parsed;
        onChange(parsed);
      }
    }}
    onBlur={() => {
      const trimmed = text.trim();
      const parsed = Number(trimmed);
      if (trimmed === '' || !Number.isFinite(parsed)) {
        setText(formatSecInput(value));
      } else {
        setText(formatSecInput(parsed));
      }
    }}
  />;
}

function SoundEditor({
  initial,
  original,
  initialDirty = false,
  onClose,
}: {
  initial: SoundPack;
  original?: SoundPack;
  initialDirty?: boolean;
  onClose: () => void;
}) {
  useLocale();
  const sounds = useSounds();
  const [pack, setPack] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(initialDirty);
  const [activate, setActivate] = useState(!original || sounds.library.activeId === original.id);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [editingClipId, setEditingClipId] = useState<string | null>(null);
  const [editingClipName, setEditingClipName] = useState('');
  const [player] = useState(createSoundPlayer);
  const input = useRef<HTMLInputElement>(null);
  const closingRef = useRef(false);
  const previewSeqRef = useRef(0);

  const otherPacksBytes = libraryBytes(sounds.library, original?.id);
  const currentPackBytes = packBytes(pack);
  const totalBytes = otherPacksBytes + currentPackBytes;

  useEffect(() => player.subscribe(isPlaying => {
    if (!isPlaying) setPlayingKey(null);
  }), [player]);

  useEffect(() => () => {
    stopChime();
    void player.dispose();
  }, [player]);

  const change = (update: (p: SoundPack) => SoundPack) => { setDirty(true); setPack(update); };

  const stopPreview = () => {
    previewSeqRef.current += 1;
    player.stop();
    stopChime();
    setPlayingKey(null);
  };

  const addSoundSources = async (sources: PackFileSource[], alreadyBusy: boolean) => {
    if (!sources.length) { if (alreadyBusy) setBusy(false); return; }
    setBusy(true);
    setError(null);
    stopPreview();
    const decoder = createSoundDecoder();
    try {
      let clipCount = pack.clips.length;
      let totalSize = otherPacksBytes + packBytes(pack);
      const added: SoundClip[] = [];
      const failures: string[] = [];
      for (const source of sources) {
        if (clipCount >= SOUND_LIMITS.clips) {
          failures.push(tr("{0}: 팩 하나에는 소리 30개까지 넣을 수 있어요.", source.name));
          continue;
        }
        try {
          const file = await source.read();
          if (!file.size || file.size > SOUND_LIMITS.clipBytes) {
            failures.push(tr("{0}: 소리 하나는 10MB 이하여야 해요.", file.name));
            continue;
          }
          if (totalSize + file.size > SOUND_LIMITS.libraryBytes) {
            failures.push(tr("{0}: 사운드 전체 크기는 60MB 이하여야 해요.", file.name));
            continue;
          }
          const clip = await importSoundFile(file, decoder);
          added.push(clip);
          clipCount += 1;
          totalSize += clip.bytes;
        } catch (err) {
          failures.push(messageOf(err));
        }
      }
      if (added.length) {
        change(p => ({ ...p, clips: [...p.clips, ...added] }));
      }
      if (failures.length) {
        if (sources.length === 1 && failures.length === 1) {
          setError(failures[0]);
        } else if (added.length > 0) {
          setError(tr("{0}개는 추가했고 {1}개는 넣지 못했어요. {2}", added.length, failures.length, failures.slice(0, 3).join(' / ')));
        } else {
          setError(failures.length === 1 ? failures[0] : tr("{0}개 파일을 넣지 못했어요. {1}", failures.length, failures.slice(0, 3).join(' / ')));
        }
      }
    } catch (err) {
      setError(messageOf(err));
    } finally {
      await decoder.close();
      setBusy(false);
    }
  };

  const cueChange = (event: SoundEvent, cue: SoundCue | undefined) => change(p => {
    const cues = { ...p.cues };
    if (cue) cues[event] = cue; else delete cues[event];
    return { ...p, cues };
  });

  const preview = async (key: string, cue: SoundCue, event?: SoundEvent) => {
    setError(null);
    if (playingKey === key) {
      stopPreview();
      return;
    }
    const seq = ++previewSeqRef.current;
    if (cue.clipId === 'builtin') {
      player.stop();
      setPlayingKey(null);
      if (event) playBuiltinCue(event, sounds.library.volume * cue.volume);
      else chime(sounds.library.volume * cue.volume);
      return;
    }
    const clip = pack.clips.find(c => c.id === cue.clipId);
    if (!clip) return;
    stopChime();
    setPlayingKey(key);
    const ok = await player.play(clip, cue, sounds.library.volume);
    if (!ok && seq === previewSeqRef.current) {
      setPlayingKey(null);
      if (player.lastOutcome === 'failed') {
        setError(tr("소리를 재생하지 못했어요. 재생 구간과 오디오 장치를 확인해 주세요."));
      }
    }
  };

  const commitClipRename = (clipId: string) => {
    const trimmed = editingClipName.trim().slice(0, 80);
    setEditingClipId(null);
    if (!trimmed) return;
    change(p => ({
      ...p,
      clips: p.clips.map(c => c.id === clipId && c.name !== trimmed ? { ...c, name: trimmed } : c),
    }));
  };

  const removeClip = async (clip: SoundClip, linkedCount: number) => {
    stopPreview();
    if (linkedCount > 0) {
      const ok = await confirmDialog({
        title: tr("'{0}' 소리를 제거할까요?", clip.name),
        message: tr("이 소리는 {0}개 상황에 연결되어 있어요. 제거하면 연결도 함께 해제돼요.", linkedCount),
        confirmLabel: tr("제거"),
        tone: 'danger',
      });
      if (!ok) return;
    }
    if (editingClipId === clip.id) setEditingClipId(null);
    change(p => ({
      ...p,
      clips: p.clips.filter(c => c.id !== clip.id),
      cues: Object.fromEntries(Object.entries(p.cues).filter(([, cue]) => cue.clipId !== clip.id)),
    }));
  };

  const close = async () => {
    if (busy || closingRef.current) return;
    stopPreview();
    if (dirty) {
      closingRef.current = true;
      try {
        const ok = await confirmDialog({
          title: tr("변경 내용을 저장하지 않고 닫을까요?"),
          message: tr("편집 중인 소리와 연결은 저장되지 않아요."),
          confirmLabel: tr("닫기"),
        });
        if (!ok) return;
      } finally {
        closingRef.current = false;
      }
    }
    onClose();
  };

  return <Dialog title={tr("사운드팩 편집")} onClose={() => void close()} className="sound-editor settings-dialog">
    <div className="dialog-form">
      <label className="field"><span>{tr("사운드팩 이름")}</span><input className="text-input" maxLength={60} value={pack.name} disabled={busy} onChange={e => change(p => ({ ...p, name: e.target.value }))} /></label>
      {(error || sounds.error) && <p className="sound-error" role="alert">{error || sounds.error}</p>}
      <section className="sound-editor-section" aria-labelledby="sound-files-title">
        <div className="sound-section-bar">
          <h3 id="sound-files-title">{tr("1. 소리 넣기")}</h3>
          <span className="muted sound-section-quota">
            {tr("{0}/{1}개 · 전체 {2}MB / {3}MB", pack.clips.length, SOUND_LIMITS.clips, megabytes(totalBytes), megabytes(SOUND_LIMITS.libraryBytes))}
          </span>
        </div>
        <p className="muted">{tr("MP3 · WAV · OGG · M4A · FLAC · WEBM. 소리 하나당 10MB·5분, 팩 하나당 30개까지 넣을 수 있어요.")}</p>
        <button className="btn" disabled={busy || pack.clips.length >= SOUND_LIMITS.clips} onClick={() => {
          if (!nativePackPicker) { input.current?.click(); return; }
          setBusy(true); setError(null);
          void withNativePackFiles('audio', async sources => { await addSoundSources(sources, true); })
            .catch(err => { setError(messageOf(err)); setBusy(false); });
        }}>{tr("소리 파일 추가")}</button>
        <input type="file" multiple accept=".mp3,.wav,.ogg,.m4a,.flac,.webm,audio/*" aria-label={tr("소리 파일")} hidden ref={input} onChange={async e => {
          const files = Array.from(e.target.files ?? []); e.target.value = ''; await addSoundSources(packFileSources(files), false);
        }} />
        {busy && <p role="status">{tr("사운드를 처리하고 있어요…")}</p>}
        <div className="sound-clips">{pack.clips.map(clip => {
          const clipKey = `clip:${clip.id}`;
          const isClipPlaying = playingKey === clipKey;
          const linkedCount = Object.values(pack.cues).filter(c => c.clipId === clip.id).length;
          const isRenaming = editingClipId === clip.id;
          return <div className="sound-clip" key={clip.id} data-playing={isClipPlaying || undefined}>
            {isRenaming ? (
              <div className="sound-clip-rename">
                <input
                  className="text-input"
                  maxLength={80}
                  autoFocus
                  aria-label={tr("{0} 소리 이름", clip.name)}
                  value={editingClipName}
                  onChange={e => setEditingClipName(e.target.value)}
                  onBlur={() => commitClipRename(clip.id)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') { e.preventDefault(); commitClipRename(clip.id); }
                    else if (e.key === 'Escape') { e.preventDefault(); setEditingClipId(null); }
                  }}
                />
              </div>
            ) : (
              <strong title={clip.name}>{clip.name}</strong>
            )}
            <span className="muted sound-clip-meta">
              {seconds(clip.duration)} · {formatBytes(clip.bytes)}{linkedCount > 0 ? ` · ${tr("{0}개 연결", linkedCount)}` : ''}
            </span>
            <div className="btn-row">
              <button
                className="btn small"
                disabled={busy}
                aria-pressed={isClipPlaying}
                aria-label={isClipPlaying ? tr("{0} 중지", clip.name) : tr("{0} 미리듣기", clip.name)}
                onClick={() => void preview(clipKey, { clipId: clip.id, start: 0, end: clampDurationDisplay(clip.duration), volume: 1 })}
              >{isClipPlaying ? tr("중지") : tr("미리듣기")}</button>
              <button
                className="text-btn"
                disabled={busy}
                aria-label={tr("{0} 이름 바꾸기", clip.name)}
                onClick={() => {
                  if (isRenaming) commitClipRename(clip.id);
                  else { setEditingClipId(clip.id); setEditingClipName(clip.name); }
                }}
              >{isRenaming ? tr("확인") : tr("이름")}</button>
              <button
                className="text-btn danger"
                disabled={busy}
                aria-label={tr("{0} 소리 제거", clip.name)}
                onClick={() => void removeClip(clip, linkedCount)}
              >{tr("제거")}</button>
            </div>
          </div>;
        })}</div>
      </section>
      <section className="sound-editor-section" aria-labelledby="sound-cues-title">
        <h3 id="sound-cues-title">{tr("2. 재생할 순간 연결")}</h3>
        <p className="muted">{tr("같은 소리를 여러 순간에 연결해도 돼요. 시작·끝 위치는 초 단위로 정하고, 미리듣기로 확인하세요.")}</p>
        {SOUND_EVENTS.map(([event, label]) => {
          const cue = pack.cues[event];
          const clip = pack.clips.find(c => c.id === cue?.clipId);
          const cueKey = `cue:${event}`;
          const isCuePlaying = playingKey === cueKey;
          const validRange = clip && cue ? isValidCueRange(cue, clip) : false;
          const safeMaxEnd = clip ? clampDurationDisplay(clip.duration) : 0;
          return <div className="sound-cue" key={event} data-playing={isCuePlaying || undefined}>
            <label htmlFor={`sound-${event}`}>{label}</label>
            <Select id={`sound-${event}`} disabled={busy} value={cue?.clipId ?? 'default'} onChange={clipId => {
              stopPreview();
              const target = pack.clips.find(c => c.id === clipId);
              cueChange(event, clipId === 'default' ? undefined : {
                clipId,
                start: 0,
                end: target ? clampDurationDisplay(target.duration) : 0,
                volume: 1,
              });
            }} options={[
              { value: 'default', label: COMPLETION_SOUNDS.includes(event) ? tr("기본 알림음") : tr("재생 안 함") },
              ...(COMPLETION_SOUNDS.includes(event) ? [{ value: 'silent', label: tr("재생 안 함") }] : event === 'focusLoop' ? [] : [{ value: 'builtin', label: tr("기본 알림음") }]),
              ...pack.clips.map(c => ({ value: c.id, label: c.name })),
            ]} />
            {clip && cue && <>
              <div className="sound-cue-presets">
                <span className="muted sound-cue-duration">{tr("전체 길이 {0}", seconds(clip.duration))}</span>
                <div className="btn-row sound-preset-row">
                  <button type="button" className="btn small sound-preset-btn" disabled={busy}
                    onClick={() => cueChange(event, { ...cue, start: 0, end: safeMaxEnd })}>{tr("전체")}</button>
                  {clip.duration > 2 && <button type="button" className="btn small sound-preset-btn" disabled={busy}
                    onClick={() => cueChange(event, { ...cue, start: 0, end: 2 })}>{tr("앞 2초")}</button>}
                  {clip.duration > 5 && <button type="button" className="btn small sound-preset-btn" disabled={busy}
                    onClick={() => cueChange(event, { ...cue, start: 0, end: 5 })}>{tr("앞 5초")}</button>}
                </div>
              </div>
              <div className="sound-cue-range">
                <label className="field"><span>{tr("시작(초)")}</span><SecondsInput
                  value={cue.start}
                  ariaLabel={tr("{0} 시작(초)", label)}
                  disabled={busy}
                  onChange={start => cueChange(event, { ...cue, start })} /></label>
                <label className="field"><span>{tr("끝(초)")}</span><SecondsInput
                  value={cue.end}
                  ariaLabel={tr("{0} 끝(초)", label)}
                  disabled={busy}
                  onChange={end => cueChange(event, { ...cue, end })} /></label>
              </div>
              {!validRange && <p className="sound-range-hint">{tr("재생 구간은 0초~{0}초 사이이고 0.01초 이상이어야 해요.", safeMaxEnd)}</p>}
              <label className="field range-field"><span className="range-head"><span>{tr("{0} 음량", label)}</span><b>{Math.round(cue.volume * 100)}%</b></span>
                <input type="range" className="cute-range" min="0" max="1" step="0.05" value={cue.volume} disabled={busy}
                  aria-valuetext={tr("{0}%", Math.round(cue.volume * 100))}
                  style={{ '--fill': `${cue.volume * 100}%` } as CSSProperties}
                  onChange={e => cueChange(event, { ...cue, volume: Number(e.target.value) })} /></label>
              <button
                className="btn small"
                disabled={busy || !validRange}
                aria-pressed={isCuePlaying}
                onClick={() => void preview(cueKey, cue, event)}
                aria-label={tr("{0} 연결 미리듣기", label)}
              >{isCuePlaying ? tr("중지") : tr("연결한 구간 듣기")}</button>
              {event === 'focusLoop' && <p className="muted">{tr("집중 중 이 구간을 반복하며 일시정지·휴식·자동 정지 중에는 멈춰요. 미리듣기는 한 번만 재생해요.")}</p>}
            </>}
            {!clip && cue && cue.clipId === 'builtin' && <>
              <label className="field range-field"><span className="range-head"><span>{tr("{0} 음량", label)}</span><b>{Math.round(cue.volume * 100)}%</b></span>
                <input type="range" className="cute-range" min="0" max="1" step="0.05" value={cue.volume} disabled={busy}
                  aria-valuetext={tr("{0}%", Math.round(cue.volume * 100))}
                  style={{ '--fill': `${cue.volume * 100}%` } as CSSProperties}
                  onChange={e => cueChange(event, { ...cue, volume: Number(e.target.value) })} /></label>
              <button
                className="btn small"
                disabled={busy}
                onClick={() => void preview(cueKey, cue, event)}
                aria-label={tr("{0} 연결 미리듣기", label)}
              >{tr("미리듣기")}</button>
            </>}
          </div>;
        })}
      </section>
      <label className="check-row"><input type="checkbox" checked={activate} disabled={busy} onChange={e => setActivate(e.target.checked)} />{tr("저장 후 이 사운드팩 사용")}</label>
      <div className="dialog-foot sound-editor-foot">
        <button className="btn" onClick={stopPreview}>{tr("미리듣기 중지")}</button>
        <button className="btn accent" disabled={busy || !pack.clips.length} onClick={async () => {
          setError(null); setBusy(true); stopPreview();
          try {
            if (!original && sounds.library.packs.length >= SOUND_LIMITS.packs) {
              throw new Error(tr("사운드팩은 최대 {0}개까지 저장할 수 있어요.", SOUND_LIMITS.packs));
            }
            const validated = validateSoundPack(pack);
            if (otherPacksBytes + packBytes(validated) > SOUND_LIMITS.libraryBytes) {
              throw new Error(tr("사운드 전체 크기는 60MB 이하여야 해요."));
            }
            if (await sounds.savePack(validated, activate, original)) onClose();
          }
          catch (err) { setError(messageOf(err)); }
          finally { setBusy(false); }
        }}>{tr("사운드팩 저장")}</button>
      </div>
    </div>
  </Dialog>;
}
