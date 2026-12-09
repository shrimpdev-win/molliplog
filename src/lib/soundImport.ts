import { tr } from '../i18n';
import { SOUND_LIMITS, soundId, validateSoundPack, type SoundClip, type SoundEvent, type SoundPack } from '../state/sound-pack';

const mimes: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  webm: 'audio/webm',
};

const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const PACK_DURATION_TOLERANCE_SECONDS = 0.25;

export interface SoundDecoder {
  decode(bytes: ArrayBuffer): Promise<AudioBuffer>;
  close(): Promise<void>;
}

export function audioBytes(clip: SoundClip): ArrayBuffer {
  const text = atob(clip.data), bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes.buffer;
}

export function createSoundDecoder(): SoundDecoder {
  let context: BaseAudioContext | null = null;
  const ensure = (): BaseAudioContext => {
    if (context) return context;
    const Offline = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext;
    if (Offline) {
      try {
        context = new Offline(1, 1, 44100);
        return context;
      } catch {
        // Fall through to live AudioContext if OfflineAudioContext is restricted.
      }
    }
    const AC = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AC) throw new Error(tr("소리를 재생하지 못했어요. 재생 구간과 오디오 장치를 확인해 주세요."));
    context = new AC();
    return context;
  };
  return {
    async decode(bytes: ArrayBuffer): Promise<AudioBuffer> {
      return ensure().decodeAudioData(bytes.slice(0));
    },
    async close(): Promise<void> {
      const current = context;
      context = null;
      if (current && 'close' in current && typeof (current as AudioContext).close === 'function') {
        await (current as AudioContext).close().catch(() => undefined);
      }
    },
  };
}

async function decodeSound(bytes: ArrayBuffer): Promise<AudioBuffer> {
  const decoder = createSoundDecoder();
  try {
    return await decoder.decode(bytes);
  } finally {
    await decoder.close();
  }
}

export async function importSoundFile(file: File, decoder?: SoundDecoder): Promise<SoundClip> {
  const dot = file.name.lastIndexOf('.');
  const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  const mime = mimes[ext];
  if (!mime) throw new Error(tr("MP3, WAV, OGG, M4A, FLAC, WEBM 파일을 골라 주세요."));
  if (!file.size || file.size > SOUND_LIMITS.clipBytes) throw new Error(tr("소리 하나는 10MB 이하여야 해요."));
  const bytes = await file.arrayBuffer();
  let buffer: AudioBuffer;
  try {
    buffer = decoder ? await decoder.decode(bytes) : await decodeSound(bytes);
  } catch {
    throw new Error(tr("'{0}'을 재생할 수 없어요. 다른 형식으로 저장해 주세요.", file.name));
  }
  if (!Number.isFinite(buffer.duration) || buffer.duration < 0.01 || buffer.duration > SOUND_LIMITS.seconds) {
    throw new Error(tr("소리는 0.01초 이상, 5분 이하여야 해요."));
  }
  let binary = '';
  const data = new Uint8Array(bytes);
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192));
  const name = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 80) || tr("새 소리");
  return { id: soundId(), name, mime, bytes: file.size, duration: buffer.duration, data: btoa(binary) };
}

export async function importSoundPack(file: File): Promise<SoundPack> {
  if (file.size > SOUND_LIMITS.libraryBytes * 1.4) {
    throw new Error(tr("사운드팩 파일이 너무 커요. 최대 60MB의 소리를 담을 수 있어요."));
  }
  let value: { format?: unknown; version?: unknown; pack?: unknown };
  try { value = JSON.parse(await file.text()); } catch { throw new Error(tr("사운드팩 JSON 파일을 읽지 못했어요.")); }
  if (!value || value.format !== 'molliplog-sound-pack' || value.version !== 1) {
    throw new Error(tr("몰입로그 사운드팩 파일을 골라 주세요."));
  }
  const pack = validateSoundPack(value.pack);
  const decoder = createSoundDecoder();
  const durations = new Map<string, number>();
  const clips: SoundClip[] = [];
  try {
    for (const clip of pack.clips) {
      let buffer: AudioBuffer;
      try {
        buffer = await decoder.decode(audioBytes(clip));
      } catch {
        throw new Error(tr("'{0}' 소리를 재생할 수 없어요.", clip.name));
      }
      if (!Number.isFinite(buffer.duration) || buffer.duration < 0.01 || buffer.duration > SOUND_LIMITS.seconds) {
        throw new Error(tr("소리는 0.01초 이상, 5분 이하여야 해요."));
      }
      if (Math.abs(buffer.duration - clip.duration) > PACK_DURATION_TOLERANCE_SECONDS) {
        throw new Error(tr("'{0}' 소리의 길이 정보가 맞지 않아요.", clip.name));
      }
      durations.set(clip.id, buffer.duration);
      clips.push({ ...clip, duration: buffer.duration });
    }
  } finally {
    await decoder.close();
  }
  const cues: SoundPack['cues'] = {};
  for (const [key, cue] of Object.entries(pack.cues)) {
    if (!cue) continue;
    const event = key as SoundEvent;
    const duration = durations.get(cue.clipId);
    if (duration !== undefined) {
      let end = Math.min(cue.end, duration);
      let start = Math.min(Math.max(0, cue.start), Math.max(0, end - 0.01));
      if (end - start < 0.01) {
        start = 0;
        end = duration;
      }
      cues[event] = { ...cue, start, end };
    } else {
      cues[event] = cue;
    }
  }
  return validateSoundPack({ ...pack, id: soundId(), clips, cues });
}

export function safeSoundExportName(name: string): string {
  let base = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!base) base = 'sound-pack';
  if (RESERVED_WINDOWS_NAME.test(base)) base = `sound-${base}`;
  return `${base}.molli-sound.json`;
}

export function exportSoundPack(pack: SoundPack): Blob {
  return new Blob(
    [JSON.stringify({ format: 'molliplog-sound-pack', version: 1, pack: validateSoundPack(pack) })],
    { type: 'application/json' },
  );
}
