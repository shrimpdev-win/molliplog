import { useEffect, useRef, useState } from 'react';
import { characterClock } from '../lib/characterClock';
import type { Mood } from '../state/types';

export const PIXEL_SIZE = 24;
export const PIXEL_FRAME_COUNT = 4;
const PIXEL_FPS = 6;

export type PixelColorKey =
  | 'O' | 'B' | 'L' | 'S' | 'C' | 'G' | 'g'
  | 'W' | 'Y' | 'P' | 'K' | 'A' | 'H' | 'M' | 'T' | 'Z' | 'X';

/** Fixed natural tomato-coral body + cocoa outline; props ('X') track the active accent color. */
export const PIXEL_COLORS: Record<PixelColorKey, string> = {
  O: '#3D2A26',
  B: '#F1756B',
  L: '#F8A9A2',
  S: '#CC5349',
  C: '#FF9DA6',
  G: '#5EC278',
  g: '#3B8F52',
  W: '#FFFDF8',
  Y: '#F8C846',
  P: '#F5D8B8',
  K: '#9E6B4F',
  A: '#B8E0FF',
  H: 'rgba(61,42,38,0.16)',
  M: '#FF8694',
  T: '#7AC4F5',
  Z: 'var(--sub)',
  X: 'var(--accent)',
};

/** Resolved colors for offscreen OS icon rendering where CSS variables are unavailable. */
export const PIXEL_ICON_COLORS: Record<PixelColorKey, string> = {
  ...PIXEL_COLORS,
  Z: '#7D635A',
  X: '#EE5D52',
};

type Grid = (PixelColorKey | null)[][];
export interface PixelRun { x: number; y: number; w: number; color: PixelColorKey }

const BODY_STAND = [
  '....OOOOOOOO....',
  '..OOLLLLLLLLOO..',
  '.OLLBBBBBBBBLLO.',
  'OLBBBBBBBBBBBBBO',
  'OBBBBBBBBBBBBBBO',
  'OBBBBBBBBBBBBBBO',
  'OBBBBBBBBBBBBBBO',
  'OBBBBBBBBBBBBBBO',
  'OBBBBBBBBBBBBBBO',
  'OBBBBBBBBBBBBBBO',
  'OSBBBBBBBBBBBBBO',
  '.OSSSSSSSSSSSSO.',
  '..OOSSSSSSSSOO..',
  '....OOOOOOOO....',
];

const BODY_SQUISH = [
  '....OOOOOOOOOO....',
  '..OOLLLLLLLLLLOO..',
  '.OLLBBBBBBBBBBLLO.',
  'OLBBBBBBBBBBBBBBBO',
  'OBBBBBBBBBBBBBBBBO',
  'OBBBBBBBBBBBBBBBBO',
  'OBBBBBBBBBBBBBBBBO',
  'OSBBBBBBBBBBBBBBBO',
  '.OSSSSSSSSSSSSSSO.',
  '..OOSSSSSSSSSSOO..',
  '....OOOOOOOOOO....',
];

function makeGrid(): Grid {
  return Array.from({ length: PIXEL_SIZE }, () => Array<PixelColorKey | null>(PIXEL_SIZE).fill(null));
}
function px(g: Grid, x: number, y: number, c: PixelColorKey) {
  if (x >= 0 && x < PIXEL_SIZE && y >= 0 && y < PIXEL_SIZE) g[y][x] = c;
}
function rect(g: Grid, x: number, y: number, w: number, h: number, c: PixelColorKey) {
  for (let j = 0; j < h; j += 1) for (let i = 0; i < w; i += 1) px(g, x + i, y + j, c);
}
function stamp(g: Grid, ox: number, oy: number, lines: readonly string[]) {
  lines.forEach((row, j) => {
    for (let i = 0; i < row.length; i += 1) {
      const ch = row[i];
      if (ch !== '.' && ch !== ' ') px(g, ox + i, oy + j, ch as PixelColorKey);
    }
  });
}

function drawSprout(g: Grid, ox: number, oy: number, tilt: -1 | 0 | 1, bloom: boolean) {
  stamp(g, ox, oy + 4, [
    '..OgGO..OgGO..',
    '....OggggO....',
  ]);
  if (tilt === -1) {
    stamp(g, ox, oy, [
      '..OOO.........',
      '.OGGGO..OOO...',
      '..OOOgOGGGO...',
      '.....OggOO....',
      '......OO......',
    ]);
  } else if (tilt === 1) {
    stamp(g, ox, oy, [
      '.........OOO..',
      '...OOO..OGGGO.',
      '...OGGGOgOOO..',
      '....OOggO.....',
      '......OO......',
    ]);
  } else {
    stamp(g, ox, oy, [
      '........OOO...',
      '..OOO..OGGGO..',
      '.OGGGOOgOOO...',
      '..OOOgGO......',
      '......OO......',
    ]);
  }
  if (bloom) {
    stamp(g, ox + 5, oy - 1, [
      '.OWO.',
      'OWYWO',
      '.OWO.',
    ]);
  }
}

export function buildPixelFrame(mood: Mood, rawFrame: number): Grid {
  const frame = ((rawFrame % PIXEL_FRAME_COUNT) + PIXEL_FRAME_COUNT) % PIXEL_FRAME_COUNT;
  const g = makeGrid();

  if (mood === 'sleepy') {
    rect(g, 4, 21, 16, 1, 'H');
    stamp(g, 3, 10, BODY_SQUISH);
    stamp(g, 7, 7, [
      '.OOO....',
      'OGGGO...',
      '.OOOgO..',
      '....OO..',
    ]);
    rect(g, 7, 15, 3, 1, 'O');
    rect(g, 14, 15, 3, 1, 'O');
    rect(g, 5, 16, 2, 1, 'C');
    rect(g, 17, 16, 2, 1, 'C');
    px(g, 11, 17, 'O'); px(g, 12, 17, 'O');
    if (frame === 0 || frame === 3) {
      stamp(g, 12, 16, ['.OO.', 'OAAO', '.OO.']);
    } else {
      stamp(g, 12, 15, ['.OOO.', 'OWAAO', 'OAAAO', '.OOO.']);
    }
    const zy = frame % 2 === 0 ? 3 : 2;
    stamp(g, 17, zy, ['ZZZ', '..Z', '.Z.', 'Z..', 'ZZZ']);
    if (frame >= 2) stamp(g, 14, zy + 4, ['ZZ', '.Z', 'ZZ']);
    return g;
  }

  let dy = 0;
  if (mood === 'idle') dy = frame === 1 || frame === 2 ? 1 : 0;
  else if (mood === 'cheer') dy = frame === 1 || frame === 2 ? -2 : 0;
  else if (mood === 'focus') dy = frame % 2 === 1 ? 1 : 0;

  const sw = mood === 'cheer' && dy < 0 ? 10 : 12;
  rect(g, 12 - Math.floor(sw / 2), 22, sw, 1, 'H');

  if (mood === 'cheer' && dy < 0) {
    stamp(g, 6, 19 + dy, ['OO.', 'OSO', '.OO']);
    stamp(g, 15, 19 + dy, ['.OO', 'OSO', 'OO.']);
  } else {
    stamp(g, 7, 20, ['OOO', 'OSO']);
    stamp(g, 14, 20, ['OOO', 'OSO']);
  }

  if (mood === 'cheer') {
    stamp(g, 1, 9 + dy, ['.OO.', 'OBBO', 'OBBO', '..OO']);
    stamp(g, 19, 9 + dy, ['.OO.', 'OBBO', 'OBBO', 'OO..']);
  } else if (mood === 'idle') {
    stamp(g, 2, 14 + dy, ['.OO', 'OBO', 'OSO', '.OO']);
    const waveY = frame === 1 || frame === 2 ? 10 : 11;
    stamp(g, 19, waveY + dy, ['.OO', 'OBO', 'OBO', 'OO.']);
  } else if (mood === 'paused') {
    stamp(g, 2, 14 + dy, ['.OO', 'OBO', 'OSO', '.OO']);
    stamp(g, 19, 14 + dy, ['OO.', 'OBO', 'OSO', 'OO.']);
  }

  stamp(g, 4, 7 + dy, BODY_STAND);

  const tilt: -1 | 0 | 1 = mood === 'rest' ? (frame < 2 ? -1 : 1) : frame === 1 ? -1 : frame === 3 ? 1 : 0;
  drawSprout(g, 5, 2 + dy, tilt, mood === 'cheer');

  rect(g, 6, 15 + dy, 2, 1, 'C');
  rect(g, 16, 15 + dy, 2, 1, 'C');

  if (mood === 'idle') {
    if (frame === 3) {
      rect(g, 8, 14 + dy, 2, 1, 'O');
      rect(g, 14, 14 + dy, 2, 1, 'O');
    } else {
      rect(g, 8, 13 + dy, 2, 2, 'O'); px(g, 8, 13 + dy, 'W');
      rect(g, 14, 13 + dy, 2, 2, 'O'); px(g, 14, 13 + dy, 'W');
    }
    px(g, 10, 15 + dy, 'O'); px(g, 11, 16 + dy, 'O'); px(g, 12, 16 + dy, 'O'); px(g, 13, 15 + dy, 'O');
  } else if (mood === 'focus') {
    stamp(g, 6, 11 + dy, [
      '.OOO....OOO.',
      'OWWWO..OWWWO',
      'OWOOWOOOWOOW',
      'OWOOW..OWOOW',
      '.OOO....OOO.',
    ]);
    rect(g, 11, 16 + dy, 2, 1, 'O');
    // Theme-accented notebook cover ('X') + moving yellow pencil
    stamp(g, 6, 17 + dy, [
      'OOOOOOO',
      'OXWWWWX',
      'OXKWWWX',
      'OOOOOOO',
    ]);
    const pxOff = frame % 2;
    stamp(g, 13 + pxOff, 15 + dy, [
      '...OO',
      '..OYO',
      '.OYO.',
      'OPO..',
      'OO...',
    ]);
    stamp(g, 5, 18 + dy, ['OO', 'BO']);
    stamp(g, 15, 18 + dy, ['OO', 'OB']);
  } else if (mood === 'rest') {
    px(g, 8, 13 + dy, 'O'); px(g, 9, 14 + dy, 'O'); px(g, 10, 13 + dy, 'O');
    px(g, 13, 13 + dy, 'O'); px(g, 14, 14 + dy, 'O'); px(g, 15, 13 + dy, 'O');
    px(g, 11, 15 + dy, 'O'); px(g, 12, 15 + dy, 'O');
    // Theme-accented mug held on the right side so steam rises cleanly outside the face
    stamp(g, 15, 15 + dy, [
      'OOOOOO.',
      'OKKKKO.',
      'OXXXXOO',
      'OWWWWO.',
      'OOOOOO.',
    ]);
    stamp(g, 2, 15 + dy, ['.OO', 'OBO', 'OSO', '.OO']);
    stamp(g, 14, 16 + dy, ['OO', 'OB', 'OO']);
    const sy = 13 - (frame % 3);
    px(g, 17 + (frame % 2), sy, 'Z');
    px(g, 19 - (frame % 2), sy - 1, 'Z');
    px(g, 17 + (frame % 2), sy - 2, 'Z');
  } else if (mood === 'paused') {
    const lookX = frame === 1 ? 1 : 0;
    rect(g, 8, 13 + dy, 2, 2, 'O'); px(g, 8 + lookX, 13 + dy, 'W');
    rect(g, 14, 13 + dy, 2, 2, 'O'); px(g, 14 + lookX, 13 + dy, 'W');
    rect(g, 11, 16 + dy, 2, 2, 'O');
    stamp(g, 16, 1, [
      '.OOOOOO.',
      'OWWWWWWO',
      'OWWWWWWO',
      '.OOOOOO.',
      '..O.....',
    ]);
    px(g, 18, 3, 'O');
    if (frame >= 1) px(g, 20, 3, 'O');
    if (frame >= 2) px(g, 22, 3, 'O');
  } else if (mood === 'cheer') {
    px(g, 8, 14 + dy, 'O'); px(g, 9, 13 + dy, 'O'); px(g, 10, 14 + dy, 'O');
    px(g, 13, 14 + dy, 'O'); px(g, 14, 13 + dy, 'O'); px(g, 15, 14 + dy, 'O');
    stamp(g, 10, 15 + dy, ['OOOO', 'OMMO', '.OO.']);
    const confetti: [number, number, PixelColorKey][][] = [
      [[2, 3, 'Y'], [21, 4, 'X'], [1, 15, 'T'], [22, 14, 'G']],
      [[3, 2, 'X'], [20, 3, 'Y'], [2, 13, 'G'], [21, 12, 'T']],
      [[2, 4, 'T'], [22, 5, 'G'], [1, 16, 'Y'], [21, 15, 'X']],
      [[1, 3, 'G'], [20, 2, 'T'], [3, 14, 'X'], [22, 13, 'Y']],
    ];
    confetti[frame].forEach(([cx, cy, cc]) => { px(g, cx, cy, cc); px(g, cx, cy + 1, cc); });
  }

  return g;
}

const runCache = new Map<string, PixelRun[]>();

/** Merge horizontal runs of identical pixels to keep SVG DOM compact. */
export function pixelRuns(mood: Mood, rawFrame: number): PixelRun[] {
  const frame = ((rawFrame % PIXEL_FRAME_COUNT) + PIXEL_FRAME_COUNT) % PIXEL_FRAME_COUNT;
  const key = `${mood}:${frame}`;
  const cached = runCache.get(key);
  if (cached) return cached;
  const grid = buildPixelFrame(mood, frame);
  const runs: PixelRun[] = [];
  for (let y = 0; y < PIXEL_SIZE; y += 1) {
    let x = 0;
    while (x < PIXEL_SIZE) {
      const color = grid[y][x];
      if (!color) { x += 1; continue; }
      let w = 1;
      while (x + w < PIXEL_SIZE && grid[y][x + w] === color) w += 1;
      runs.push({ x, y, w, color });
      x += w;
    }
  }
  runCache.set(key, runs);
  return runs;
}

export function PixelMolly({ mood = 'idle', size = 96, className }: { mood?: Mood; size?: number; className?: string }) {
  const root = useRef<SVGSVGElement>(null);
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let previous = -1;
    return characterClock.subscribe(element as unknown as HTMLElement, (elapsed, moving) => {
      const nextFrame = moving ? Math.floor((elapsed * PIXEL_FPS) / 1000) % PIXEL_FRAME_COUNT : 0;
      if (nextFrame !== previous) {
        previous = nextFrame;
        setFrame(nextFrame);
      }
      if (!moving) return false;
      const step = Math.floor((elapsed * PIXEL_FPS) / 1000) + 1;
      return Math.max(1, Math.ceil((step * 1000) / PIXEL_FPS - elapsed));
    });
  }, [mood]);

  const runs = pixelRuns(mood, frame);
  return (
    <svg
      ref={root}
      className={'molly molly-pixel' + (className ? ` ${className}` : '')}
      data-mood={mood}
      data-builtin="pixel"
      data-frame={frame}
      width={size}
      height={size}
      viewBox={`0 0 ${PIXEL_SIZE} ${PIXEL_SIZE}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {runs.map((run) => (
        <rect
          key={`${run.y}-${run.x}`}
          x={run.x}
          y={run.y}
          width={run.w}
          height={1}
          fill={PIXEL_COLORS[run.color]}
        />
      ))}
    </svg>
  );
}
