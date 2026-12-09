import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import type { Mood, Timer } from '../state/types';

const INK = '#3D2A26';

/** 타이머 상태에 맞는 몰리 표정 */
export function moodOf(timer: Timer): Mood {
  if (timer.running && timer.programGate?.active === false) return 'paused';
  if (timer.running) return timer.kind === 'pomodoro' && timer.phase !== 'focus' ? 'rest' : 'focus';
  return timer.elapsed > 0 ? 'paused' : 'idle';
}

/**
 * 몰입로그 캐릭터 몰리. 몸 색은 강조색(--mascot)을 따른다.
 * 상태는 옆의 글자로 이미 알려 주므로 화면 읽기 프로그램에는 숨긴다.
 */
export function Molly({ mood = 'idle', size = 96, className }: { mood?: Mood; size?: number; className?: string }) {
  useLocale();
  const cheer = mood === 'cheer';
  return (
    <svg
      className={'molly' + (className ? ` ${className}` : '')}
      data-mood={mood}
      width={size}
      height={size}
      viewBox="0 0 120 120"
      aria-hidden="true"
    >
      <ellipse className="molly-shadow" cx="60" cy="111" rx="31" ry="5" />
      <g className="molly-bob">
        <g className="molly-limb">
          {cheer ? (
            <>
              <ellipse cx="15" cy="50" rx="6.5" ry="9.5" transform="rotate(-38 15 50)" />
              <ellipse cx="105" cy="50" rx="6.5" ry="9.5" transform="rotate(38 105 50)" />
            </>
          ) : (
            <>
              <ellipse cx="18" cy="84" rx="6.5" ry="8.5" transform="rotate(28 18 84)" />
              <ellipse cx="102" cy="84" rx="6.5" ry="8.5" transform="rotate(-28 102 84)" />
            </>
          )}
        </g>
        <path className="molly-body" d="M60 28c27 0 46 17 46 41s-19 37-46 37-46-13-46-37 19-41 46-41z" />
        <ellipse cx="60" cy="90" rx="31" ry="14" fill="#FFFFFF" opacity="0.14" />
        <ellipse cx="35" cy="50" rx="9" ry="5.5" fill="#FFFFFF" opacity="0.5" transform="rotate(-28 35 50)" />
        <path d="M60 30c0-6 1.5-10 4.5-13.5" stroke="#3F9A5C" strokeWidth="4" strokeLinecap="round" fill="none" />
        <path d="M63.5 18c6-7.5 15.5-8.5 22-5.5-3 7.5-13 11.5-22 5.5z" fill="#5DB97A" />
        <path d="M60.5 23c-5-6.5-13.5-7.5-19-4.5 3 6.5 11.5 9.5 19 4.5z" fill="#73CC8E" />
        {mood === 'focus' && (
          <g>
            <path d="M15 55Q60 31 105 55L105 65Q60 42 15 65Z" fill="#FFFFFF" />
            <path d="M103 57l13-7-1.5 11z" fill="#FFFFFF" />
            <path d="M103 61l12 6-9 5z" fill="#FFFFFF" />
            <text className="molly-band" x="60" y="52.5" textAnchor="middle">
              {tr("집중")}</text>
          </g>
        )}
        <ellipse cx="33" cy="77" rx="8" ry="4.5" fill="#FF9F96" opacity="0.8" />
        <ellipse cx="87" cy="77" rx="8" ry="4.5" fill="#FF9F96" opacity="0.8" />
        <Face mood={mood} />
      </g>
      <Extras mood={mood} />
    </svg>
  );
}

function Face({ mood }: { mood: Mood }) {
  useLocale();
  const line = { stroke: INK, strokeWidth: 3.4, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' } as const;
  switch (mood) {
    case 'cheer':
      return (
        <>
          <path {...line} d="M39 69l6-6 6 6" />
          <path {...line} d="M69 69l6-6 6 6" />
          <path d="M51 76q9 13 18 0z" fill={INK} />
          <ellipse cx="60" cy="81.5" rx="4.5" ry="2.6" fill="#FF8D8D" />
        </>
      );
    case 'rest':
      return (
        <>
          <path {...line} d="M39 66q6 5 12 0" />
          <path {...line} d="M69 66q6 5 12 0" />
          <path {...line} strokeWidth={2.8} d="M56 79q4 3 8 0" />
        </>
      );
    case 'sleepy':
      return (
        <>
          <path {...line} d="M39 68h12" />
          <path {...line} d="M69 68h12" />
          <path {...line} strokeWidth={2.8} d="M56 79q4 3 8 0" />
        </>
      );
    case 'paused':
      return (
        <>
          <Eyes y={65} look={-2.4} />
          <circle cx="60" cy="79" r="3.6" fill={INK} />
        </>
      );
    case 'focus':
      return (
        <>
          <Eyes y={67} />
          <path {...line} strokeWidth={3} d="M55 79q5 2.5 10 0" />
        </>
      );
    default:
      return (
        <>
          <Eyes y={67} />
          <path {...line} strokeWidth={3} d="M54 77q6 6 12 0" />
        </>
      );
  }
}

function Eyes({ y, look = -1.8 }: { y: number; look?: number }) {
  useLocale();
  return (
    <g className="molly-eyes">
      <circle cx="45" cy={y} r="5.2" fill={INK} />
      <circle cx="75" cy={y} r="5.2" fill={INK} />
      <circle cx="46.8" cy={y + look} r="1.7" fill="#FFFFFF" />
      <circle cx="76.8" cy={y + look} r="1.7" fill="#FFFFFF" />
    </g>
  );
}

function Extras({ mood }: { mood: Mood }) {
  useLocale();
  switch (mood) {
    case 'cheer':
      return (
        <g className="molly-sparkle" fill="#F5B84B">
          <path d="M14 24l2.5 6 6 2.5-6 2.5-2.5 6-2.5-6-6-2.5 6-2.5z" />
          <path d="M104 16l2 4.5 4.5 2-4.5 2-2 4.5-2-4.5-4.5-2 4.5-2z" />
          <path d="M110 64l1.6 3.6 3.6 1.6-3.6 1.6-1.6 3.6-1.6-3.6-3.6-1.6 3.6-1.6z" />
        </g>
      );
    case 'rest':
      return (
        <g className="molly-float" fill="#7A9A4E">
          <ellipse cx="97" cy="35" rx="4.6" ry="3.6" transform="rotate(-20 97 35)" />
          <rect x="100.2" y="17" width="2.4" height="18" rx="1.2" />
          <path d="M102.6 17q7 2 7 9.5-3-4.5-7-4.5z" />
        </g>
      );
    case 'sleepy':
      return (
        <g className="molly-float molly-zzz">
          <text x="93" y="35" fontSize="16">
            Z
          </text>
          <text x="106" y="22" fontSize="11">
            z
          </text>
        </g>
      );
    case 'paused':
      return (
        <g className="molly-float">
          <circle className="molly-bubble" cx="102" cy="26" r="11" />
          <text className="molly-q" x="102" y="31" textAnchor="middle" fontSize="14">
            ?
          </text>
        </g>
      );
    default:
      return null;
  }
}
