export type AmbientMode = 'off' | 'rain' | 'pink' | 'fire';

/** 파일 없이 만드는 저음 중심 노이즈. 출력은 -1..1 안에 제한한다. */
export function noiseSamples(mode: Exclude<AmbientMode, 'off'>, length: number, random = Math.random): Float32Array {
  const samples = new Float32Array(length);
  const rows = new Float32Array(10);
  let brown = 0;
  let crackle = 0;
  for (let i = 0; i < length; i++) {
    const white = random() * 2 - 1;
    if (mode === 'rain') {
      samples[i] = white * 0.55;
    } else if (mode === 'pink') {
      let sum = white;
      // Each row changes at a different octave, approximating a 1/f noise spectrum.
      for (let octave = 0; octave < rows.length; octave++) {
        if (i % (2 ** octave) === 0) rows[octave] = random() * 2 - 1;
        sum += rows[octave];
      }
      samples[i] = sum / (rows.length + 1);
    } else {
      brown = (brown + white * 0.025) / 1.025;
      if (random() < 0.0008) crackle = random() * 0.7;
      crackle *= 0.96;
      samples[i] = Math.max(-1, Math.min(1, brown * 3 + white * crackle));
    }
  }
  // A short fade at the loop seam avoids a discontinuity between buffer edges.
  const fade = Math.min(256, Math.floor(length / 2));
  for (let i = 0; i < fade; i++) {
    samples[i] *= i / fade;
    samples[length - 1 - i] *= i / fade;
  }
  return samples;
}

function browserAudioContext(): AudioContext | null {
  try {
    if (typeof window === 'undefined') return null;
    const Constructor = window.AudioContext ?? window.webkitAudioContext;
    return Constructor ? new Constructor() : null;
  } catch {
    return null;
  }
}

export function createAmbientAudio(factory: () => AudioContext | null = browserAudioContext) {
  let context: AudioContext | null = null;
  let source: AudioBufferSourceNode | null = null;
  let filter: BiquadFilterNode | null = null;
  let gain: GainNode | null = null;
  let playingMode: AmbientMode = 'off';
  let generation = 0;
  let wanted = false;
  let stopHandle: ReturnType<typeof setTimeout> | undefined;
  let idleHandle: ReturnType<typeof setTimeout> | undefined;

  const clearStop = () => {
    if (stopHandle !== undefined) clearTimeout(stopHandle);
    stopHandle = undefined;
  };
  const clearIdle = () => {
    if (idleHandle !== undefined) clearTimeout(idleHandle);
    idleHandle = undefined;
  };
  const scheduleIdleSuspend = (c: AudioContext, revision: number) => {
    clearIdle();
    idleHandle = setTimeout(() => {
      idleHandle = undefined;
      if (context !== c || revision !== generation || wanted || source || c.state !== 'running') return;
      try { void c.suspend().catch(() => {}); } catch { /* Optional audio. */ }
    }, 3000);
  };
  const disconnect = () => {
    try { source?.stop(); } catch { /* Already stopped or not yet started. */ }
    source?.disconnect();
    filter?.disconnect();
    gain?.disconnect();
    source = null;
    filter = null;
    gain = null;
    playingMode = 'off';
  };

  /** 첫 사용자 제스처에서 배경 오디오 컨텍스트도 함께 자동재생 잠금을 해제한다. */
  function unlock(): void {
    try {
      if (!context || context.state === 'closed') context = factory();
      if (!context) return;
      const c = context;
      const revision = generation;
      if (c.state !== 'running') {
        void c.resume().then(() => {
          if (context === c && revision === generation && !wanted && !source && c.state === 'running') {
            scheduleIdleSuspend(c, revision);
          }
        }).catch(() => {});
      } else if (!wanted && !source) {
        scheduleIdleSuspend(c, revision);
      }
    } catch {
      // Optional audio must not interrupt user actions.
    }
  }

  async function run(mode: AmbientMode, volume: number, shouldPlay: boolean): Promise<boolean> {
    const revision = ++generation;
    clearStop();
    clearIdle();
    wanted = shouldPlay && mode !== 'off';
    if (!wanted) {
      if (!context || context.state === 'closed') return false;
      gain?.gain.cancelScheduledValues(context.currentTime);
      gain?.gain.setTargetAtTime(0, context.currentTime, 0.02);
      const fadingContext = context;
      stopHandle = setTimeout(() => {
        if (revision !== generation || wanted) return;
        disconnect();
        void fadingContext.suspend().catch(() => {});
      }, 100);
      return false;
    }
    try {
      if (!context || context.state === 'closed') context = factory();
      if (!context) return false;
      if (playingMode !== mode || !source) {
        disconnect();
        const buffer = context.createBuffer(1, Math.round(context.sampleRate * 3), context.sampleRate);
        buffer.getChannelData(0).set(noiseSamples(mode as Exclude<AmbientMode, 'off'>, buffer.length));
        source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        filter = context.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = mode === 'rain' ? 3500 : mode === 'pink' ? 1800 : 1200;
        filter.Q.value = 0.5;
        gain = context.createGain();
        gain.gain.setValueAtTime(0, context.currentTime);
        source.connect(filter).connect(gain).connect(context.destination);
        source.start();
        playingMode = mode;
      }
      const level = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0;
      gain!.gain.cancelScheduledValues(context.currentTime);
      gain!.gain.setTargetAtTime(level * 0.35, context.currentTime, 0.03);
      if (context.state !== 'running') await context.resume();
      if (revision !== generation) {
        if (!wanted && context.state !== 'closed') await context.suspend();
        return false;
      }
      return context.state === 'running';
    } catch {
      // Optional audio must not interrupt timers when a device or autoplay is unavailable.
      return false;
    }
  }

  function stop(): void { void run('off', 0, false); }
  async function dispose(): Promise<void> {
    generation++;
    wanted = false;
    clearStop();
    clearIdle();
    disconnect();
    const old = context;
    context = null;
    if (old && old.state !== 'closed') await old.close().catch(() => {});
  }
  return { run, stop, unlock, dispose };
}

export const ambient = createAmbientAudio();
