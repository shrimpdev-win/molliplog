import { useId } from 'react';
import { DEFAULT_BUILTIN_CHARACTER, type BuiltinCharacterId } from '../state/builtinCharacter';
import type { Mood, Timer } from '../state/types';
import { PixelMolly } from './PixelMolly';

const INK = '#3D2A26';
const CREAM = '#FFFDF8';
const CREAM_SHADE = '#EFE3D5';
const TOMATO = '#F1756B';
const TOMATO_SHADE = '#D45A50';

/** 타이머 상태에 맞는 몰리 표정 */
export function moodOf(timer: Timer): Mood {
  if (timer.running && timer.programGate?.active === false) return 'paused';
  if (timer.running) return timer.kind === 'pomodoro' && timer.phase !== 'focus' ? 'rest' : 'focus';
  return timer.elapsed > 0 ? 'paused' : 'idle';
}

/**
 * 몰입로그 기본 캐릭터 몰리 (3종 내장: 크림 고양이 기본 · 선화 몰리 · 도트 몰리).
 * 몸통 색은 테마와 무관하게 고정해 자연 대비를 지키고, 스카프·소품만 강조색(--accent)을 따른다.
 * 상태는 옆의 글자로 이미 알려 주므로 화면 읽기 프로그램에는 숨긴다.
 */
export function Molly({
  mood = 'idle',
  size = 96,
  className,
  variant = DEFAULT_BUILTIN_CHARACTER,
}: {
  mood?: Mood;
  size?: number;
  className?: string;
  variant?: BuiltinCharacterId;
}) {
  if (variant === 'pixel') return <PixelMolly mood={mood} size={size} className={className} />;
  if (variant === 'tomato') return <InkTomatoMolly mood={mood} size={size} className={className} />;
  return <CreamCatMolly mood={mood} size={size} className={className} />;
}

/** 기본 캐릭터: 크림 고양이 몰리 (시안 2) — 크림 몸통 + #3D2A26 선화 + 테마색 스카프·소품 */
function CreamCatMolly({ mood, size, className }: { mood: Mood; size: number; className?: string }) {
  const clipId = useId();
  const classes = 'molly molly-cat' + (className ? ` ${className}` : '');

  if (mood === 'sleepy') {
    const loafPath = 'M60 44 C36 44, 20 57, 20 77 C20 94, 35 101, 60 101 C85 101, 100 94, 100 77 C100 57, 84 44, 60 44 Z';
    return (
      <svg className={classes} data-mood="sleepy" data-builtin="cat" width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
        <defs><clipPath id={clipId}><path d={loafPath} /></clipPath></defs>
        <ellipse className="molly-shadow" cx="60" cy="105" rx="37" ry="5" />
        <g className="molly-bob">
          <path d="M34 54 C24 38, 32 32, 46 44" fill={CREAM} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
          <path d="M35 50 C31 41, 35 38, 42 45" fill="#F6C3C0" />
          <path d="M86 54 C96 38, 88 32, 74 44" fill={CREAM} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
          <path d="M85 50 C89 41, 85 38, 78 45" fill="#F6C3C0" />
          <path d={loafPath} fill={CREAM} />
          <g clipPath={`url(#${clipId})`}>
            <path d="M16 86 Q60 97 104 86 L104 108 L16 108 Z" fill={CREAM_SHADE} />
            <path d="M55 44 L55 51 M60 44 L60 53 M65 44 L65 51" stroke="#E5D3C2" strokeWidth="2.6" strokeLinecap="round" />
          </g>
          <path d={loafPath} fill="none" stroke={INK} strokeWidth="3.6" strokeLinejoin="round" />
          <path d="M27 83 Q60 92 93 83 C95 88 92 94 86 95 Q60 101 34 95 C28 94 25 88 27 83 Z" fill="var(--accent)" stroke={INK} strokeWidth="3" strokeLinejoin="round" />
          <path d="M86 94 C101 94, 105 81, 95 77 C88 75, 84 82, 87 87" fill={CREAM} stroke={INK} strokeWidth="3.2" strokeLinecap="round" />
          <g opacity="0.62">
            <ellipse cx="37" cy="76" rx="6.2" ry="3.4" fill="#FF9FA6" />
            <ellipse cx="83" cy="76" rx="6.2" ry="3.4" fill="#FF9FA6" />
          </g>
          <path d="M41 70 Q46 73 51 70 M69 70 Q74 73 79 70" stroke={INK} strokeWidth="3" strokeLinecap="round" fill="none" />
          <path d="M56 76 Q58 78.5 60 76.5 Q62 78.5 64 76" stroke={INK} strokeWidth="2.4" strokeLinecap="round" fill="none" />
          <g className="molly-sleep-bubble">
            <circle cx="65" cy="78" r="5.5" fill="#DCEEFF" fillOpacity="0.86" stroke={INK} strokeWidth="2" />
            <circle cx="63.5" cy="76.2" r="1.4" fill="#FFFFFF" />
          </g>
        </g>
        <g className="molly-float molly-zzz" fontWeight="800">
          <text x="90" y="39" fontSize="14">z</text>
          <text x="101" y="28" fontSize="11">z</text>
        </g>
      </svg>
    );
  }

  const bodyPath = 'M60 27 C41 27, 27 38, 27 55 C27 64, 30 70, 31 75 C29 89, 37 99, 47 100 L47 103 C47 107, 55 107, 56 101 L64 101 C65 107, 73 107, 73 103 L73 100 C83 99, 91 89, 89 75 C90 70, 93 64, 93 55 C93 38, 79 27, 60 27 Z';
  const cheer = mood === 'cheer';
  const focus = mood === 'focus';
  const rest = mood === 'rest';
  const paused = mood === 'paused';

  return (
    <svg className={classes} data-mood={mood} data-builtin="cat" width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
      <defs><clipPath id={clipId}><path d={bodyPath} /></clipPath></defs>
      <ellipse className="molly-shadow" cx="60" cy="109" rx="26" ry="4.5" />
      <g className="molly-bob">
        <path className="molly-tail" d="M84 88 C99 86, 108 74, 103 63 C100 57, 92 60, 93 67 C94 73, 90 79, 83 80" fill={CREAM} stroke={INK} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
        <g>
          <path d="M33 43 C27 23, 35 16, 49 29" fill={CREAM} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
          <path d="M36 39 C33 27, 38 23, 46 30" fill="#F8C2BE" />
          {paused ? (
            <path d="M84 41 C95 29, 97 23, 86 24 C79 25, 74 28, 71 31" fill={CREAM} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
          ) : (
            <>
              <path d="M87 43 C93 23, 85 16, 71 29" fill={CREAM} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
              <path d="M84 39 C87 27, 82 23, 74 30" fill="#F8C2BE" />
            </>
          )}
        </g>
        {cheer && (
          <>
            <path d="M31 77 C17 70, 14 55, 22 51 C28 49, 32 58, 33 67" fill={CREAM} stroke={INK} strokeWidth="3.3" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M89 77 C103 70, 106 55, 98 51 C92 49, 88 58, 87 67" fill={CREAM} stroke={INK} strokeWidth="3.3" strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}
        {paused && (
          <path d="M89 79 C97 83, 96 92, 89 91" fill={CREAM} stroke={INK} strokeWidth="3.2" strokeLinecap="round" />
        )}
        {mood === 'idle' && (
          <>
            <path d="M31 79 C23 83, 24 92, 31 91" fill={CREAM} stroke={INK} strokeWidth="3.2" strokeLinecap="round" />
            <path d="M89 74 C99 69, 103 60, 97 56 C92 54, 88 60, 87 67" fill={CREAM} stroke={INK} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}
        <path d={bodyPath} fill={CREAM} />
        <g clipPath={`url(#${clipId})`}>
          <path d="M22 90 Q60 100 98 90 L98 112 L22 112 Z" fill={CREAM_SHADE} />
          <path d="M55 27 L55 34 M60 27 L60 36 M65 27 L65 34" stroke="#E5D3C2" strokeWidth="2.6" strokeLinecap="round" />
        </g>
        <path d={bodyPath} fill="none" stroke={INK} strokeWidth="3.6" strokeLinejoin="round" strokeLinecap="round" />
        <g>
          {cheer ? (
            <path d="M73 79 C83 78, 92 72, 95 66 L98 73 C93 81, 84 86, 73 86 Z" fill="var(--accent)" stroke={INK} strokeWidth="2.8" strokeLinejoin="round" />
          ) : (
            <path d="M71 78 L77 92 C78 94, 74 96, 71 95 L65 82 Z" fill="var(--accent)" stroke={INK} strokeWidth="2.8" strokeLinejoin="round" />
          )}
          <path d="M31 73 Q60 82 89 73 C91 77 90 81 86 82 Q60 90 34 82 C30 81 29 77 31 73 Z" fill="var(--accent)" stroke={INK} strokeWidth="3" strokeLinejoin="round" />
          <path d="M40 79 Q60 85 80 79" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" opacity="0.45" fill="none" />
          <circle cx="71" cy="80" r="4.6" fill="var(--accent-edge)" stroke={INK} strokeWidth="2.6" />
        </g>
        <g>
          <g opacity="0.62">
            <ellipse cx="38" cy="61" rx="6" ry="3.5" fill="#FF9CA3" />
            <ellipse cx="82" cy="61" rx="6" ry="3.5" fill="#FF9CA3" />
            <path d="M35.5 62.5l1.8-3M38.5 62.5l1.8-3M79.5 62.5l1.8-3M82.5 62.5l1.8-3" stroke="#D9626B" strokeWidth="1.3" strokeLinecap="round" />
          </g>
          <g stroke={INK} strokeWidth="2" strokeLinecap="round" opacity="0.55">
            <path d="M23 57 L30 58 M23 62 L30 61.5" />
            <path d="M97 57 L90 58 M97 62 L90 61.5" />
          </g>
        </g>
        <CatFace mood={mood} />
        {focus && (
          <g>
            <rect x="37" y="83" width="27" height="17" rx="3" transform="rotate(-5 50 91)" fill="var(--accent)" stroke={INK} strokeWidth="2.6" />
            <rect x="41" y="85" width="20" height="13" rx="1.8" transform="rotate(-5 51 91)" fill={CREAM} stroke={INK} strokeWidth="1.8" />
            <path d="M45 90 h11 M45 94 h8" stroke="#BCA89D" strokeWidth="1.8" strokeLinecap="round" />
            <g transform="translate(75 88) rotate(-32)">
              <g className="molly-pencil">
                <rect x="-13" y="-3.2" width="21" height="6.4" rx="1.5" fill="#F8C846" stroke={INK} strokeWidth="2.2" />
                <polygon points="-13,-3.2 -19,0 -13,3.2" fill="#F6DFC2" stroke={INK} strokeWidth="2" strokeLinejoin="round" />
                <circle cx="-18" cy="0" r="1.1" fill={INK} />
              </g>
            </g>
            <ellipse cx="36" cy="89" rx="5.6" ry="4.8" fill={CREAM} stroke={INK} strokeWidth="2.8" />
            <ellipse cx="77" cy="89" rx="5.6" ry="4.8" fill={CREAM} stroke={INK} strokeWidth="2.8" />
          </g>
        )}
        {rest && (
          <g>
            <g className="molly-steam" stroke="var(--sub)" strokeWidth="2.1" strokeLinecap="round" fill="none" opacity="0.72">
              <path d="M55 79 Q52 74 55 70" />
              <path d="M64 78 Q67 73 64 69" />
            </g>
            <path d="M68 86 C74 86, 74 94, 68 94" fill="none" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
            <rect x="50" y="83" width="19" height="15" rx="4" fill="var(--accent)" stroke={INK} strokeWidth="2.6" />
            <rect x="53" y="85" width="13" height="3" rx="1.2" fill={CREAM} opacity="0.7" />
            <ellipse cx="47" cy="90" rx="5.6" ry="4.6" fill={CREAM} stroke={INK} strokeWidth="2.8" />
            <ellipse cx="73" cy="90" rx="5.6" ry="4.6" fill={CREAM} stroke={INK} strokeWidth="2.8" />
          </g>
        )}
        {paused && (
          <path d="M32 82 C33 88, 42 86, 46 74 C48 69, 42 66, 38 71" fill={CREAM} stroke={INK} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        )}
      </g>
      {cheer && (
        <g className="molly-confetti">
          <path d="M16 32 c2-3 6-3 6 1 c0 3-6 6-6 6 s-6-3-6-6 c0-4 4-4 6-1z" fill="#FF8E96" stroke={INK} strokeWidth="1.7" />
          <circle cx="104" cy="30" r="3.4" fill="#F8C846" stroke={INK} strokeWidth="1.7" />
          <path d="M98 18 v10 m0-10 l7 -2 v8" fill="none" stroke="var(--ink)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="96" cy="28" r="2.4" fill="var(--accent)" />
        </g>
      )}
      {paused && (
        <g className="molly-float">
          <circle cx="95" cy="38" r="2.4" fill={CREAM} stroke={INK} strokeWidth="2" />
          <rect x="92" y="14" width="24" height="17" rx="8.5" fill={CREAM} stroke={INK} strokeWidth="2.3" />
          <circle cx="99" cy="22.5" r="1.6" fill={INK} />
          <circle cx="104" cy="22.5" r="1.6" fill={INK} />
          <circle cx="109" cy="22.5" r="1.6" fill={INK} />
        </g>
      )}
    </svg>
  );
}

function CatFace({ mood }: { mood: Mood }) {
  switch (mood) {
    case 'cheer':
      return (
        <>
          <path d="M41 55 Q46.5 48 52 55 M68 55 Q73.5 48 79 55" stroke={INK} strokeWidth="3.2" strokeLinecap="round" fill="none" />
          <path d="M54 60 Q60 69 66 60 Z" fill={INK} />
          <ellipse cx="60" cy="64" rx="3.4" ry="2" fill="#FF9595" />
        </>
      );
    case 'rest':
      return (
        <>
          <path d="M41 54 Q46.5 59 52 54 M68 54 Q73.5 59 79 54" stroke={INK} strokeWidth="3" strokeLinecap="round" fill="none" />
          <path d="M55 61 Q57.5 64 60 61.5 Q62.5 64 65 61" stroke={INK} strokeWidth="2.4" strokeLinecap="round" fill="none" />
        </>
      );
    case 'paused':
      return (
        <>
          <g className="molly-eyes">
            <ellipse cx="46.5" cy="54.5" rx="3.6" ry="4.2" fill={INK} />
            <ellipse cx="73.5" cy="54.5" rx="3.6" ry="4.2" fill={INK} />
            <circle cx="47.6" cy="52.6" r="1.2" fill="#FFFFFF" />
            <circle cx="74.6" cy="52.6" r="1.2" fill="#FFFFFF" />
          </g>
          <path d="M43 47 Q46.5 45 50 47 M70 46 Q73.5 48 77 45" stroke={INK} strokeWidth="2" strokeLinecap="round" fill="none" />
          <circle cx="60" cy="62.5" r="2.8" fill={INK} />
        </>
      );
    case 'focus':
      return (
        <>
          <g className="molly-eyes">
            <ellipse cx="46.5" cy="55" rx="3.5" ry="4" fill={INK} />
            <ellipse cx="73.5" cy="55" rx="3.5" ry="4" fill={INK} />
            <circle cx="47.5" cy="53.6" r="1.1" fill="#FFFFFF" />
            <circle cx="74.5" cy="53.6" r="1.1" fill="#FFFFFF" />
          </g>
          <g>
            <circle cx="46.5" cy="55" r="8.8" fill="#FFFFFF" fillOpacity="0.22" stroke={INK} strokeWidth="2.4" />
            <circle cx="73.5" cy="55" r="8.8" fill="#FFFFFF" fillOpacity="0.22" stroke={INK} strokeWidth="2.4" />
            <path d="M55.3 55 H64.7" stroke={INK} strokeWidth="2.4" />
          </g>
          <path d="M56.5 63.5 Q60 62.5 63.5 63.5" stroke={INK} strokeWidth="2.5" strokeLinecap="round" fill="none" />
        </>
      );
    default:
      return (
        <>
          <g className="molly-eyes">
            <ellipse cx="46.5" cy="54.5" rx="3.6" ry="4.3" fill={INK} />
            <ellipse cx="73.5" cy="54.5" rx="3.6" ry="4.3" fill={INK} />
            <circle cx="47.6" cy="52.9" r="1.2" fill="#FFFFFF" />
            <circle cx="74.6" cy="52.9" r="1.2" fill="#FFFFFF" />
          </g>
          <path d="M44 47.5 Q46.5 46.2 49 47.5 M71 47.5 Q73.5 46.2 76 47.5" stroke={INK} strokeWidth="1.9" strokeLinecap="round" fill="none" />
          <ellipse cx="60" cy="58.2" rx="2.1" ry="1.4" fill="#E89396" />
          <path d="M54.5 61 Q57.2 64.5 60 61.5 Q62.8 64.5 65.5 61" stroke={INK} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </>
      );
  }
}

/** 내장 선택지: 선화 토마토 몰리 (시안 1) — 토마토 몸통 고정 + #3D2A26 선화 + 테마색 소품 */
function InkTomatoMolly({ mood, size, className }: { mood: Mood; size: number; className?: string }) {
  const clipId = useId();
  const classes = 'molly molly-tomato' + (className ? ` ${className}` : '');
  const sleepy = mood === 'sleepy';
  const cheer = mood === 'cheer';
  const focus = mood === 'focus';
  const rest = mood === 'rest';
  const paused = mood === 'paused';
  const idle = mood === 'idle';
  const bodyPath = sleepy
    ? 'M60 44 C38 44, 18 57, 17 77 C17 95, 34 103, 60 103 C86 103, 103 95, 103 77 C102 57, 82 44, 60 44 Z'
    : 'M60 36 C41 36, 22 49, 21 71 C20 91, 35 101, 60 101 C85 101, 100 91, 99 71 C98 49, 79 36, 60 36 Z';
  const calyxY = sleepy ? 44 : 36;
  const fy = sleepy ? 73 : 67;

  return (
    <svg className={classes} data-mood={mood} data-builtin="tomato" width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
      <defs><clipPath id={clipId}><path d={bodyPath} /></clipPath></defs>
      <ellipse className="molly-shadow" cx="60" cy="108" rx={sleepy ? 35 : 29} ry="4.8" />
      <g className="molly-bob">
        {!sleepy && (cheer ? (
          <>
            <ellipse cx="45" cy="102" rx="7" ry="5" transform="rotate(-14 45 102)" fill={TOMATO_SHADE} stroke={INK} strokeWidth="3.2" />
            <ellipse cx="75" cy="102" rx="7" ry="5" transform="rotate(14 75 102)" fill={TOMATO_SHADE} stroke={INK} strokeWidth="3.2" />
          </>
        ) : (
          <>
            <ellipse cx="46" cy="102" rx="7.5" ry="5" fill={TOMATO_SHADE} stroke={INK} strokeWidth="3.2" />
            <ellipse cx="74" cy="102" rx="7.5" ry="5" fill={TOMATO_SHADE} stroke={INK} strokeWidth="3.2" />
          </>
        ))}
        {cheer && (
          <>
            <path d="M26 67 C13 60, 11 47, 19 44 C26 42, 30 51, 31 59" fill={TOMATO} stroke={INK} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M94 67 C107 60, 109 47, 101 44 C94 42, 90 51, 89 59" fill={TOMATO} stroke={INK} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}
        {idle && (
          <>
            <path d="M23 73 C14 78, 15 88, 22 88 C26 88, 28 84, 28 80" fill={TOMATO} stroke={INK} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M96 69 C106 64, 109 55, 103 52 C98 50, 93 56, 92 63" fill={TOMATO} stroke={INK} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}
        {paused && (
          <path d="M97 73 C106 78, 105 88, 98 88 C94 88, 92 84, 92 80" fill={TOMATO} stroke={INK} strokeWidth="3.4" strokeLinecap="round" />
        )}
        {sleepy && (
          <>
            <path d="M21 82 C13 85, 13 94, 21 94" fill={TOMATO} stroke={INK} strokeWidth="3.4" strokeLinecap="round" />
            <path d="M99 82 C107 85, 107 94, 99 94" fill={TOMATO} stroke={INK} strokeWidth="3.4" strokeLinecap="round" />
          </>
        )}
        <path d={bodyPath} fill={TOMATO} />
        <g clipPath={`url(#${clipId})`}>
          <path d="M12 86 Q60 99 108 86 L108 110 L12 110 Z" fill={TOMATO_SHADE} opacity="0.34" />
          <path d="M33 50 Q38 45 45 43.5" stroke="#FFFFFF" strokeWidth="3.2" strokeLinecap="round" fill="none" opacity="0.5" />
        </g>
        <path d={bodyPath} fill="none" stroke={INK} strokeWidth="3.8" strokeLinejoin="round" strokeLinecap="round" />
        <g>
          <path d={`M60 ${calyxY + 2} C51 ${calyxY - 1}, 43 ${calyxY + 2}, 41 ${calyxY + 7} C48 ${calyxY + 8}, 55 ${calyxY + 6}, 60 ${calyxY + 4} Z`} fill="#4BA864" stroke={INK} strokeWidth="2.8" strokeLinejoin="round" />
          <path d={`M60 ${calyxY + 2} C69 ${calyxY - 1}, 77 ${calyxY + 2}, 79 ${calyxY + 7} C72 ${calyxY + 8}, 65 ${calyxY + 6}, 60 ${calyxY + 4} Z`} fill="#4BA864" stroke={INK} strokeWidth="2.8" strokeLinejoin="round" />
          <path d={`M55 ${calyxY + 3} Q60 ${calyxY + 12} 65 ${calyxY + 3} Z`} fill="#5EC078" stroke={INK} strokeWidth="2.6" strokeLinejoin="round" />
        </g>
        {sleepy ? (
          <g className="molly-sprout">
            <path d={`M60 ${calyxY + 1} Q58 34 51 31`} stroke={INK} strokeWidth="3.2" strokeLinecap="round" fill="none" />
            <path d="M51 31 C42 29, 39 36, 46 39 C51 40, 54 35, 51 31 Z" fill="#63C27D" stroke={INK} strokeWidth="2.8" strokeLinejoin="round" />
          </g>
        ) : (
          <g className="molly-sprout">
            <path d={`M60 ${calyxY + 1} Q60 25 65 18`} stroke={INK} strokeWidth="3.4" strokeLinecap="round" fill="none" />
            <path d="M64 21 C71 12, 82 13, 83 20 C79 26, 69 27, 64 21 Z" fill="#64C47E" stroke={INK} strokeWidth="2.8" strokeLinejoin="round" />
            <path d="M60 25 C54 18, 44 19, 43 25 C47 30, 56 30, 60 25 Z" fill="#7AD391" stroke={INK} strokeWidth="2.8" strokeLinejoin="round" />
            {cheer && (
              <g transform="translate(65 15)">
                <circle cx="0" cy="-6" r="4.3" fill={CREAM} stroke={INK} strokeWidth="2.2" />
                <circle cx="5.7" cy="-1.8" r="4.3" fill={CREAM} stroke={INK} strokeWidth="2.2" />
                <circle cx="3.5" cy="4.8" r="4.3" fill={CREAM} stroke={INK} strokeWidth="2.2" />
                <circle cx="-3.5" cy="4.8" r="4.3" fill={CREAM} stroke={INK} strokeWidth="2.2" />
                <circle cx="-5.7" cy="-1.8" r="4.3" fill={CREAM} stroke={INK} strokeWidth="2.2" />
                <circle cx="0" cy="0" r="3.8" fill="var(--accent)" stroke={INK} strokeWidth="2" />
              </g>
            )}
          </g>
        )}
        <g opacity="0.65">
          <ellipse cx="36" cy={fy + 7} rx="6.5" ry="3.8" fill="#FF9898" />
          <ellipse cx="84" cy={fy + 7} rx="6.5" ry="3.8" fill="#FF9898" />
          <path d={`M33 ${fy + 8.5}l2-3.2M36.5 ${fy + 8.5}l2-3.2M81.5 ${fy + 8.5}l2-3.2M85 ${fy + 8.5}l2-3.2`} stroke="#D95E66" strokeWidth="1.35" strokeLinecap="round" />
        </g>
        <TomatoFace mood={mood} />
        {focus && (
          <g>
            <rect x="39" y="82" width="26" height="18" rx="3" transform="rotate(-6 52 91)" fill="var(--accent)" stroke={INK} strokeWidth="2.6" />
            <rect x="42" y="84" width="20" height="14" rx="2" transform="rotate(-6 52 91)" fill={CREAM} stroke={INK} strokeWidth="1.8" />
            <path d="M45 89 h12 M46 93 h9" stroke="#C5B2A8" strokeWidth="1.8" strokeLinecap="round" />
            <g transform="translate(74 87) rotate(-28)">
              <g className="molly-pencil">
                <rect x="-14" y="-3.5" width="22" height="7" rx="1.5" fill="#F8C846" stroke={INK} strokeWidth="2.4" />
                <polygon points="-14,-3.5 -20,0 -14,3.5" fill="#F6DFC2" stroke={INK} strokeWidth="2.2" strokeLinejoin="round" />
                <circle cx="-19" cy="0" r="1.2" fill={INK} />
              </g>
            </g>
            <ellipse cx="38" cy="88" rx="6" ry="5" fill={TOMATO} stroke={INK} strokeWidth="3" />
            <ellipse cx="77" cy="87" rx="6" ry="5" fill={TOMATO} stroke={INK} strokeWidth="3" />
          </g>
        )}
        {rest && (
          <g>
            <g className="molly-steam" stroke="var(--sub)" strokeWidth="2.2" strokeLinecap="round" fill="none" opacity="0.72">
              <path d="M55 77 Q52 72 55 68" />
              <path d="M64 76 Q67 71 64 67" />
            </g>
            <path d="M69 84 C75 84, 75 93, 69 93" fill="none" stroke={INK} strokeWidth="2.8" strokeLinecap="round" />
            <rect x="49" y="81" width="21" height="17" rx="4.5" fill="var(--accent)" stroke={INK} strokeWidth="2.8" />
            <rect x="52" y="83" width="15" height="3.5" rx="1.5" fill={CREAM} opacity="0.75" />
            <ellipse cx="46" cy="89" rx="5.8" ry="4.8" fill={TOMATO} stroke={INK} strokeWidth="3" />
            <ellipse cx="74" cy="89" rx="5.8" ry="4.8" fill={TOMATO} stroke={INK} strokeWidth="3" />
          </g>
        )}
        {paused && (
          <path d="M27 77 C27 87, 37 89, 44 82 C46 79, 43 74, 38 75" fill={TOMATO} stroke={INK} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        )}
      </g>
      {cheer && (
        <g className="molly-confetti">
          <circle cx="17" cy="28" r="3.4" fill="#F8C846" stroke={INK} strokeWidth="1.8" />
          <path d="M101 23 c2-3 6-3 6 1 c0 3-6 6-6 6 s-6-3-6-6 c0-4 4-4 6-1z" fill="var(--accent)" stroke={INK} strokeWidth="1.8" strokeLinejoin="round" />
          <rect x="104" y="45" width="6" height="4" rx="1.5" transform="rotate(24 107 47)" fill="#7AD391" stroke={INK} strokeWidth="1.6" />
          <rect x="10" y="51" width="5.5" height="3.8" rx="1.5" transform="rotate(-22 13 53)" fill="#7CB9F5" stroke={INK} strokeWidth="1.6" />
        </g>
      )}
      {paused && (
        <g className="molly-float">
          <circle cx="94" cy="36" r="2.6" fill={CREAM} stroke={INK} strokeWidth="2" />
          <rect x="91" y="13" width="24" height="17" rx="8.5" fill={CREAM} stroke={INK} strokeWidth="2.4" />
          <circle cx="98" cy="21.5" r="1.7" fill={INK} />
          <circle cx="103" cy="21.5" r="1.7" fill={INK} />
          <circle cx="108" cy="21.5" r="1.7" fill={INK} />
        </g>
      )}
      {sleepy && (
        <g className="molly-float molly-zzz" fontWeight="800">
          <text x="90" y="37" fontSize="14">z</text>
          <text x="101" y="26" fontSize="11">z</text>
        </g>
      )}
    </svg>
  );
}

function TomatoFace({ mood }: { mood: Mood }) {
  switch (mood) {
    case 'cheer':
      return (
        <>
          <path d="M41 68 Q47 60 53 68 M67 68 Q73 60 79 68" stroke={INK} strokeWidth="3.4" strokeLinecap="round" fill="none" />
          <path d="M53 73 Q60 83 67 73 Z" fill={INK} />
          <ellipse cx="60" cy="77.2" rx="3.8" ry="2.2" fill="#FF9494" />
        </>
      );
    case 'rest':
      return (
        <>
          <path d="M41 65 Q47 71 53 65 M67 65 Q73 71 79 65" stroke={INK} strokeWidth="3.2" strokeLinecap="round" fill="none" />
          <path d="M56 73 Q60 76.5 64 73" stroke={INK} strokeWidth="2.8" strokeLinecap="round" fill="none" />
        </>
      );
    case 'sleepy':
      return (
        <>
          <path d="M42 74 Q47 76 52 74 M68 74 Q73 76 78 74" stroke={INK} strokeWidth="3.2" strokeLinecap="round" fill="none" />
          <path d="M57 81 Q60 83 63 81" stroke={INK} strokeWidth="2.6" strokeLinecap="round" fill="none" />
          <g className="molly-sleep-bubble">
            <circle cx="66" cy="80" r="5.5" fill="#DCEEFF" fillOpacity="0.82" stroke={INK} strokeWidth="2" />
            <circle cx="64.5" cy="78.2" r="1.4" fill="#FFFFFF" />
          </g>
        </>
      );
    case 'paused':
      return (
        <>
          <g className="molly-eyes">
            <ellipse cx="47" cy="66" rx="3.8" ry="4.4" fill={INK} />
            <ellipse cx="73" cy="66" rx="3.8" ry="4.4" fill={INK} />
            <circle cx="48.2" cy="64" r="1.2" fill="#FFFFFF" />
            <circle cx="74.2" cy="64" r="1.2" fill="#FFFFFF" />
          </g>
          <path d="M43 58 Q47 56 51 58 M69 57 Q73 59 77 56" stroke={INK} strokeWidth="2.2" strokeLinecap="round" fill="none" />
          <circle cx="60" cy="75" r="3.1" fill={INK} />
        </>
      );
    case 'focus':
      return (
        <>
          <g className="molly-eyes">
            <ellipse cx="47" cy="67" rx="3.7" ry="4.2" fill={INK} />
            <ellipse cx="73" cy="67" rx="3.7" ry="4.2" fill={INK} />
            <circle cx="48" cy="65.4" r="1.15" fill="#FFFFFF" />
            <circle cx="74" cy="65.4" r="1.15" fill="#FFFFFF" />
          </g>
          <g>
            <circle cx="47" cy="67" r="9.4" fill="#FFFFFF" fillOpacity="0.18" stroke={INK} strokeWidth="2.6" />
            <circle cx="73" cy="67" r="9.4" fill="#FFFFFF" fillOpacity="0.18" stroke={INK} strokeWidth="2.6" />
            <path d="M56.4 67 H63.6" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
          </g>
          <path d="M56 76.5 Q60 75 64 76.5" stroke={INK} strokeWidth="2.8" strokeLinecap="round" fill="none" />
        </>
      );
    default:
      return (
        <>
          <g className="molly-eyes">
            <ellipse cx="47" cy="67" rx="3.8" ry="4.5" fill={INK} />
            <ellipse cx="73" cy="67" rx="3.8" ry="4.5" fill={INK} />
            <circle cx="48.1" cy="65.3" r="1.2" fill="#FFFFFF" />
            <circle cx="74.1" cy="65.3" r="1.2" fill="#FFFFFF" />
          </g>
          <path d="M54.5 73.5 Q57.2 77 60 74.2 Q62.8 77 65.5 73.5" stroke={INK} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </>
      );
  }
}
