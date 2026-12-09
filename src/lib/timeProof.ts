import { tr } from '../i18n';
import { elapsedClock, startOfDay, toDateInput, timeOfDay } from './time';
import { isFlowFocus, overlapMs, pendingSegments, targetOf, workElapsed } from '../state/selectors';
import type { Project, Session, Settings, Timer } from '../state/types';

export type TimeProof = { name: string; milliseconds: number; capturedAt: number; scope?: string; laps?: readonly number[] };
// Keep each PNG within the native capture size limit, even for long stopwatch runs.
export const LAPS_PER_IMAGE = 80;
export function timerProof(timer: Timer, settings: Settings, now: number, projects: Project[] = [], sessions: Session[] = []): TimeProof {
  const limit = isFlowFocus(timer) ? Infinity : targetOf(timer, settings, projects) ?? Infinity;
  if (timer.kind === 'pomodoro') {
    const from = startOfDay(now);
    let milliseconds = 0;
    for (const session of sessions) {
      if (session.kind === 'pomodoro' && session.projectId === timer.projectId) milliseconds += overlapMs(session, from, now);
    }
    // A phase may already have saved part of its work after a setting change.
    // Count only its remaining focus segments, clipped to the capture's local day.
    if (timer.phase === 'focus') {
      for (const segment of pendingSegments(timer, now, limit)) {
        milliseconds += Math.max(0, Math.min(segment.end, now) - Math.max(segment.start, from));
      }
    }
    return { name: projects.find(project => project.id === timer.projectId)?.name ?? timer.name,
      milliseconds, capturedAt: now, scope: tr("오늘 집중 총합") };
  }
  return {
    name: timer.name,
    milliseconds: Math.max(0, Math.min(limit, workElapsed(timer, now))), capturedAt: now,
    ...(timer.kind === 'stopwatch' && timer.laps.length && projects.find(p => p.id === timer.projectId)?.captureStopwatchLaps
      ? { laps: timer.laps.slice() } : {}),
  };
}
export async function renderTimeProof(proof: TimeProof, portrait: CanvasImageSource, page = 0): Promise<Blob> {
  const headings = [tr("랩"), tr("누적"), tr("구간")];
  const end = Math.max(0, (proof.laps?.length ?? 0) - page * LAPS_PER_IMAGE);
  const rows = Math.min(end, LAPS_PER_IMAGE);
  await document.fonts.load('32px "Gowun Dodum"', `${proof.name}${proof.scope ?? ''}${rows ? headings.join('') + tr("랩 {0}", 1) : ''}0123456789`);
  await document.fonts.load('90px "Jua"', '0123456789:');
  const canvas = document.createElement('canvas'); canvas.width = 1080; canvas.height = 1080 + (rows ? 104 + rows * 80 : 0);
  const ctx = canvas.getContext('2d'); if (!ctx) throw new Error(tr("인증 이미지를 만들지 못했어요."));
  const palette = { background: '#f9e6dc', ink: '#573d36', accent: '#df735b', light: '#fffaf4' };
  ctx.fillStyle = palette.background; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalAlpha = 0.25; ctx.strokeStyle = palette.accent; ctx.lineWidth = 2;
  for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.arc(1040, 10, 170 + i * 65, 0, Math.PI * 2); ctx.stroke(); }
  ctx.globalAlpha = 1;
  ctx.fillStyle = palette.light; ctx.beginPath(); ctx.roundRect(70, 80, 940, 920, 42); ctx.fill();
  const text = (value: string, y: number, size: number, color = palette.ink, font = 'Gowun Dodum') => {
    ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.font = `${size}px "${font}", sans-serif`; ctx.fillText(value, 540, y);
  };
  text(`${toDateInput(proof.capturedAt).replaceAll('-', '.')}  ·  ${timeOfDay(proof.capturedAt)}`, 204, 30);
  ctx.drawImage(portrait, 380, 280, 320, 320);
  if (proof.scope) text(proof.scope, 625, 28, palette.accent);
  const clock = elapsedClock(proof.milliseconds);
  ctx.font = '156px "Jua", sans-serif';
  const size = Math.min(156, 156 * 800 / ctx.measureText(clock).width);
  text(clock, 755, size, palette.ink, 'Jua');
  {
    ctx.font = '34px "Gowun Dodum", sans-serif';
    let name = proof.name;
    if (ctx.measureText(name).width > 770) {
      const chars = Array.from(name.slice(0, 256));
      let lo = 0, hi = chars.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (ctx.measureText(chars.slice(0, mid).join('') + '…').width <= 770) lo = mid;
        else hi = mid - 1;
      }
      name = chars.slice(0, lo).join('') + '…';
    }
    text(name, 842, 34);
  }
  if (rows && proof.laps) {
    const top = 1080;
    ctx.fillStyle = '#332a26';
    ctx.beginPath(); ctx.roundRect(18, top, 1044, 72 + rows * 80, 28); ctx.fill();
    const row = (values: string[], y: number) => {
      ctx.textAlign = 'left'; ctx.fillText(values[0], 60, y, 290);
      ctx.textAlign = 'right'; ctx.fillText(values[1], 654, y, 300); ctx.fillText(values[2], 1020, y, 300);
    };
    ctx.font = '32px "Gowun Dodum", sans-serif';
    ctx.fillStyle = '#efcfab';
    row(headings, top + 48);
    ctx.font = '36px "Gowun Dodum", sans-serif';
    for (let offset = 0; offset < rows; offset++) {
      const index = end - offset - 1;
      const total = proof.laps[index], split = total - (proof.laps[index - 1] ?? 0);
      const y = top + 72 + offset * 80;
      ctx.fillStyle = '#51443d'; ctx.fillRect(44, y, 992, 2);
      ctx.fillStyle = palette.light;
      row([tr("랩 {0}", index + 1), elapsedClock(total), elapsedClock(split)], y + 53);
    }
  }
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(tr("PNG를 만들지 못했어요."))), 'image/png'));
}
