import { useId, type ReactNode } from 'react';

const SIZE = 228;
const STROKE = 15;
/** 진행 끝에 붙는 동그라미 반지름 */
const KNOB = 10;

/** Every timer reserves the same status and character/clock area. */
export function TimerVisual({ bubble, className = '', children }: { bubble?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <div className={`timer-visual ${className}`}>
      <div className="timer-status-slot">{bubble && <span className="bubble timer-status">{bubble}</span>}</div>
      {children}
    </div>
  );
}

/** Keep status in normal flow so it never covers the progress ring or clock. */
export function Ring({
  progress,
  label,
  bubble,
  children,
}: {
  progress: number;
  label: string;
  bubble?: ReactNode;
  children: ReactNode;
}) {
  const mid = SIZE / 2;
  // 끝 동그라미가 그림 밖으로 잘리지 않게 그만큼 안쪽에 그린다
  const r = mid - KNOB - 3;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(1, progress));
  const angle = p * 2 * Math.PI - Math.PI / 2;
  const face = useId();
  // 링 안쪽 문자판. 시계 숫자가 빈 공간에 떠 보이지 않게 은은한 판을 깐다
  const faceR = r - STROKE / 2 - 7;
  const tickR = faceR - 9;
  return (
    <TimerVisual bubble={bubble}>
    <div className="ring">
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={label}>
        <defs>
          <radialGradient id={face} cx="50%" cy="38%" r="62%">
            <stop offset="0" className="ring-face-in" />
            <stop offset="1" className="ring-face-out" />
          </radialGradient>
        </defs>
        <circle className="ring-face" cx={mid} cy={mid} r={faceR} fill={`url(#${face})`} />
        <g className="ring-ticks">
          {/* 6시 자리는 아래 설명 칸이 차지한다 */}
          {Array.from({ length: 12 }, (_, i) => i === 6 ? null : (() => {
            const a = (i / 12) * 2 * Math.PI - Math.PI / 2;
            return <circle key={i} cx={mid + tickR * Math.cos(a)} cy={mid + tickR * Math.sin(a)} r={i % 3 ? 1.6 : 2.6} />;
          })())}
        </g>
        <circle className="ring-track" cx={mid} cy={mid} r={r} fill="none" strokeWidth={STROKE} />
        <circle
          className="ring-arc"
          cx={mid}
          cy={mid}
          r={r}
          fill="none"
          strokeWidth={STROKE}
          strokeLinecap="round"
          strokeOpacity={p > 0 ? 1 : 0}
          strokeDasharray={`${(c * p).toFixed(2)} ${c.toFixed(2)}`}
          transform={`rotate(-90 ${mid} ${mid})`}
        />
        {p > 0 && (
          <g className="ring-knob">
            <circle cx={mid + r * Math.cos(angle)} cy={mid + r * Math.sin(angle)} r={KNOB} strokeWidth={4} />
            <circle className="ring-knob-dot" cx={mid + r * Math.cos(angle)} cy={mid + r * Math.sin(angle)} r={3} />
          </g>
        )}
      </svg>
      <div className="ring-center">{children}</div>
    </div>
    </TimerVisual>
  );
}
