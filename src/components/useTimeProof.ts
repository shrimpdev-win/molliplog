import { tr } from '../i18n';
import { useRef, useState } from 'react';
import { invoke } from '../lib/native';
import { isDesktopApp } from '../lib/platform';
import { openCaptureDirectory, type SavedCapture } from '../lib/captureLocation';
import { renderCharacterIcon } from '../lib/characterIcon';
import { LAPS_PER_IMAGE, renderTimeProof, timerProof } from '../lib/timeProof';
import { toDateInput } from '../lib/time';
import { useCharacters } from '../state/characters';
import { useStore } from '../state/store';
import type { Timer } from '../state/types';
import { moodOf } from './Molly';
import defaultCharacterUrl from '../../app-icon.svg?url';

/** Freeze the default mascot's theme colors before any asynchronous work. */
function defaultPortraitUrl(): { url: string; revoke: boolean } {
  const source = document.querySelector<SVGSVGElement>('.tb-left svg.logo')
    ?? document.querySelector<SVGSVGElement>('.mini svg.molly');
  if (!source) return { url: defaultCharacterUrl, revoke: false };
  const clone = source.cloneNode(true) as SVGSVGElement;
  const originals = [source, ...source.querySelectorAll('*')];
  const copies = [clone, ...clone.querySelectorAll('*')];
  originals.forEach((node, index) => {
    const style = getComputedStyle(node);
    const properties = ['fill', 'stroke', 'stroke-width', 'stroke-opacity', 'opacity', 'stroke-linecap', 'stroke-linejoin'];
    copies[index].setAttribute('style', properties.map(key => `${key}:${style.getPropertyValue(key)}`).join(';'));
  });
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', '240'); clone.setAttribute('height', '240');
  return { url: URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' })), revoke: true };
}

export function useTimeProof() {
  const { state, toast } = useStore();
  const characters = useCharacters();
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const save = async (timer: Timer) => {
    if (active.current || characters.loading || characters.saving) return false;
    active.current = true; setBusy(true);
    const proof = timerProof(timer, state.settings, Date.now(), state.projects, state.sessions);
    const pack = characters.library.packs.find(item => item.id === characters.library.activeId);
    const urls: string[] = [];
    try {
      if (!pack && characters.storageError) throw new Error(tr("캐릭터를 불러오지 못했어요. 설정에서 다시 불러온 뒤 저장해 주세요."));
      let portrait: CanvasImageSource;
      if (pack) {
        const pixels = await renderCharacterIcon(pack, async image => {
          const url = URL.createObjectURL(await characters.readImage(image.id)); urls.push(url); return url;
        }, { size: 240, mood: moodOf(timer) });
        if (!pixels) throw new Error(tr("캐릭터를 인증 이미지에 담지 못했어요."));
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 240;
        const context = canvas.getContext('2d'); if (!context) throw new Error(tr("캐릭터를 그리지 못했어요."));
        context.putImageData(new ImageData(new Uint8ClampedArray(pixels), 240, 240), 0, 0);
        portrait = canvas;
      } else {
        const { url, revoke } = defaultPortraitUrl(); if (revoke) urls.push(url);
        const image = new Image(); image.src = url; await image.decode(); portrait = image;
      }
      const pages = Math.max(1, Math.ceil((proof.laps?.length ?? 0) / LAPS_PER_IMAGE));
      const stem = `molliplog-time-${toDateInput(proof.capturedAt)}-${proof.capturedAt}`;
      let directory: string | undefined;
      for (let page = 0; page < pages; page++) {
        const blob = await renderTimeProof(proof, portrait, page);
        const suffix = pages > 1 ? `-${String(page + 1).padStart(String(pages).length, '0')}-of-${pages}` : '';
        const fileName = `${stem}${suffix}.png`;
        if (isDesktopApp) {
          const saved = await invoke<SavedCapture>('save_time_proof', { fileName, bytes: Array.from(new Uint8Array(await blob.arrayBuffer())) });
          directory = saved.directory;
        } else {
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a'); link.href = url; link.download = fileName;
          document.body.appendChild(link); link.click(); link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 30_000);
        }
      }
      if (directory) {
        toast(tr("캡처를 저장했어요 · {0}", directory), { label: tr("폴더 열기"), run: () => {
          void openCaptureDirectory().catch(error => toast(typeof error === 'string' ? error : tr("저장 폴더를 열지 못했어요.")));
        } }, undefined, tr("캡처 저장됨"));
      } else {
        toast(tr("인증 이미지를 저장했어요"));
      }
      return true;
    } catch (error) { toast(error instanceof Error ? error.message : typeof error === 'string' ? error : tr("인증 이미지를 저장하지 못했어요. 다시 눌러 주세요.")); return false; }
    finally { urls.forEach(url => URL.revokeObjectURL(url)); active.current = false; setBusy(false); }
  };
  return { save, busy: busy || characters.loading || characters.saving };
}
