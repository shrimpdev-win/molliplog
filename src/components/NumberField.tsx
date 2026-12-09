import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import type { InputHTMLAttributes } from 'react';
import { Icon } from './Icon';

/**
 * 숫자 칸. 기본 위아래 화살표 대신 양옆에 − + 버튼을 둔다.
 * 키보드는 칸 안에서 ↑ ↓ 로 그대로 조절한다(버튼은 Tab 순서에서 뺀다).
 */
export function NumberField({
  value,
  onChange,
  onCommit,
  min,
  max,
  step = 1,
  label,
  className,
  inputStep,
  ...input
}: {
  value: string;
  onChange: (text: string) => void;
  /** − + 버튼으로 바꾼 값을 바로 확정할 때 */
  onCommit?: (text: string) => void;
  min?: number;
  max?: number;
  /** − + 버튼이 움직이는 크기 */
  step?: number;
  /** 버튼 이름에 쓴다: '집중(분) 늘리기' */
  label: string;
  className?: string;
  /** 입력 칸의 step 속성(기본은 step 과 같다) */
  inputStep?: number | 'any';
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'min' | 'max' | 'step'>) {
  useLocale();
  const n = Number(value);
  const known = value.trim() !== '' && Number.isFinite(n);
  const bump = (direction: 1 | -1) => {
    const base = known ? n : (min ?? 0);
    let next = Math.round((base + direction * step) / step) * step;
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    const text = String(Number(next.toFixed(2)));
    onChange(text);
    onCommit?.(text);
  };
  return (
    <span className={'num-field' + (className ? ` ${className}` : '') + (input.disabled ? ' disabled' : '')}>
      <button
        type="button"
        className="num-step"
        tabIndex={-1}
        aria-label={tr("{0} 줄이기", label)}
        disabled={input.disabled || (known && min !== undefined && n <= min)}
        onClick={() => bump(-1)}
      >
        <Icon name="minus" size={13} strokeWidth={3} />
      </button>
      <input
        {...input}
        type="number"
        value={value}
        min={min}
        max={max}
        step={inputStep ?? step}
        onChange={(e) => onChange(e.target.value)}
      />
      <button
        type="button"
        className="num-step"
        tabIndex={-1}
        aria-label={tr("{0} 늘리기", label)}
        disabled={input.disabled || (known && max !== undefined && n >= max)}
        onClick={() => bump(1)}
      >
        <Icon name="plus" size={13} strokeWidth={3} />
      </button>
    </span>
  );
}
