import { invoke } from './native';
import { isDesktopApp } from './platform';

export interface PackFileSource { name: string; read(): Promise<File> }
interface PickedFile { id?: string; name: string; error?: string }
export type PickKind = 'character' | 'sound' | 'image' | 'audio' | 'background';
/** 일반 파일 입력 창은 '항상 위' 로 고정한 앱 뒤에 가려질 수 있어, Windows 앱은 앱이 소유한 선택 창을 쓴다. */
export const nativePackPicker = isDesktopApp && typeof navigator !== 'undefined' && /Win/i.test(navigator.platform);
export const packFileSources = (files: File[]): PackFileSource[] => files.map(file => ({ name: file.name, read: async () => file }));

const MIME: Record<string, string> = {
  json: 'application/json', png: 'image/png', webp: 'image/webp', gif: 'image/gif', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', webm: 'audio/webm',
};
const mimeOf = (name: string) => MIME[name.split('.').pop()?.toLowerCase() ?? ''] ?? '';

/** Read only the files picked in the native dialog, one at a time, then release unused handles. */
export async function withNativePackFiles(kind: PickKind, consume: (files: PackFileSource[]) => Promise<void>): Promise<void> {
  const selected = await invoke<PickedFile[]>('choose_pack_files', { kind }).catch(error => { throw new Error(String(error)); });
  const releaseIds = selected.map(file => file.id).filter((id): id is string => typeof id === 'string' && id.length > 0);
  try {
    if (selected.length) await consume(selected.map(({ id, name, error }) => ({ name, read: async () => {
      if (error || !id) throw new Error(error || '파일을 읽지 못했어요.');
      const bytes = await invoke<ArrayBuffer>('read_pack_file', { id }).catch(err => { throw new Error(String(err)); });
      return new File([bytes], name, { type: mimeOf(name) });
    } })));
  } finally {
    if (releaseIds.length) await invoke('release_pack_files', { ids: releaseIds }).catch(() => {});
  }
}
