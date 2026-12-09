import { ambient } from './ambient';
import type { SoundEvent } from '../state/sound-pack';

interface TonePattern {
  freqs: readonly number[];
  step: number;
  duration: number;
  peak: number;
  type?: OscillatorType;
}

const DEFAULT_CHIME: TonePattern = { freqs: [784, 1047, 1319], step: 0.16, duration: 0.7, peak: 0.22, type: 'sine' };

const BUILTIN_PATTERNS: Partial<Record<SoundEvent, TonePattern>> = {
  focusComplete: DEFAULT_CHIME,
  countdownComplete: DEFAULT_CHIME,
  breakComplete: { freqs: [659, 880, 1175], step: 0.16, duration: 0.65, peak: 0.2, type: 'sine' },
  start: { freqs: [587, 880], step: 0.08, duration: 0.22, peak: 0.16, type: 'sine' },
  resume: { freqs: [659, 988], step: 0.08, duration: 0.22, peak: 0.16, type: 'sine' },
  pause: { freqs: [659, 523], step: 0.08, duration: 0.22, peak: 0.15, type: 'sine' },
  reset: { freqs: [523, 392], step: 0.07, duration: 0.2, peak: 0.14, type: 'sine' },
  lap: { freqs: [1047], step: 0, duration: 0.16, peak: 0.16, type: 'sine' },
  save: { freqs: [784, 1047], step: 0.09, duration: 0.28, peak: 0.18, type: 'sine' },
  phaseChange: { freqs: [698, 932], step: 0.1, duration: 0.3, peak: 0.18, type: 'sine' },
};

let ctx: AudioContext | null = null;
let idleHandle: ReturnType<typeof setTimeout> | undefined;
let generation = 0;
let starting = 0;
const activeNodes = new Set<{ osc: OscillatorNode; gain: GainNode }>();

function clearIdle(): void {
  if (idleHandle !== undefined) clearTimeout(idleHandle);
  idleHandle = undefined;
}

function suspendWhenIdle(c: AudioContext, rev: number, delay = 3000): void {
  clearIdle();
  idleHandle = setTimeout(() => {
    idleHandle = undefined;
    if (ctx !== c || rev !== generation || activeNodes.size > 0 || starting > 0 || c.state !== 'running') return;
    try { void c.suspend().catch(() => {}); } catch { /* Optional device. */ }
  }, delay);
}

function disconnectActive(): void {
  for (const node of activeNodes) {
    try { node.osc.onended = null; } catch { /* Optional device. */ }
    try { node.osc.stop(); } catch { /* Already ended. */ }
    try { node.osc.disconnect(); } catch { /* Optional device. */ }
    try { node.gain.disconnect(); } catch { /* Optional device. */ }
  }
  activeNodes.clear();
}

function getContext(): AudioContext | null {
  try {
    if (ctx && ctx.state !== 'closed') return ctx;
    const AC = window.AudioContext ?? window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    return ctx;
  } catch {
    // Audio is optional: unavailable devices must not stop timer actions.
    ctx = null;
    return null;
  }
}

/** 자동 재생 제한 때문에 사용자가 처음 누를 때 차임·배경 오디오를 함께 깨워 둔다 */
export function unlockAudio(): void {
  const c = getContext();
  const rev = generation;
  if (c && c.state !== 'running') {
    try {
      void c.resume().then(() => {
        if (ctx === c && rev === generation && activeNodes.size === 0 && starting === 0 && c.state === 'running') {
          suspendWhenIdle(c, rev);
        }
      }).catch(() => {});
    } catch {
      // Some WebViews throw synchronously when audio is unavailable.
    }
  } else if (c?.state === 'running' && activeNodes.size === 0 && starting === 0) {
    suspendWhenIdle(c, rev);
  }
  ambient.unlock();
}

/** 재생 중인 내장 차임·효과음을 즉시 멈추고 정리한다 */
export function stopChime(): void {
  generation++;
  clearIdle();
  disconnectActive();
  if (ctx?.state === 'running') {
    try { void ctx.suspend().catch(() => {}); } catch { /* Optional device. */ }
  }
}

/** 파일 없이 만든 세 음 차임 */
export function chime(volume = 1): void {
  void playPattern(DEFAULT_CHIME, volume).catch(() => {});
}

/** 이벤트 종류에 맞춘 내장 효과음을 재생한다 */
export function playBuiltinCue(event: SoundEvent, volume = 1): void {
  const pattern = BUILTIN_PATTERNS[event];
  if (!pattern) return;
  void playPattern(pattern, volume).catch(() => {});
}

async function playPattern(pattern: TonePattern, volume: number): Promise<void> {
  if (!Number.isFinite(volume) || volume <= 0) return;
  const rev = ++generation;
  clearIdle();
  disconnectActive();
  const c = getContext();
  if (!c) return;
  starting++;
  try {
    if (c.state !== 'running') await c.resume();
    if (rev !== generation || ctx !== c || c.state !== 'running') return;
    const t0 = c.currentTime + 0.02;
    const level = Math.min(1, volume);
    const peak = Math.max(0.0001, pattern.peak * level);
    const tailOffset = (pattern.freqs.length - 1) * pattern.step + pattern.duration + 0.05;
    pattern.freqs.forEach((freq, i) => {
      const osc = c.createOscillator();
      const gain = c.createGain();
      const entry = { osc, gain };
      osc.type = pattern.type ?? 'sine';
      osc.frequency.value = freq;
      const t = t0 + i * pattern.step;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(peak, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + pattern.duration);
      osc.connect(gain).connect(c.destination);
      activeNodes.add(entry);
      osc.onended = () => {
        activeNodes.delete(entry);
        try { osc.disconnect(); } catch { /* Optional device. */ }
        try { gain.disconnect(); } catch { /* Optional device. */ }
        if (activeNodes.size === 0 && rev === generation && starting === 0 && ctx === c) {
          suspendWhenIdle(c, rev);
        }
      };
      osc.start(t);
      osc.stop(t + pattern.duration + 0.05);
    });
    suspendWhenIdle(c, rev, Math.ceil(tailOffset * 1000) + 3000);
  } finally {
    starting = Math.max(0, starting - 1);
  }
}
