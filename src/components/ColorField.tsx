import { tr, localized } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { hexToRgb } from '../lib/util';
import { Popover } from './Popover';

/** 몰리와 어울리는 추천 색. 프로젝트 색 · 테마 색을 고를 때 같이 쓴다 */
export const PALETTE: { name: string; color: string }[] = localized([
  { name: '토마토', color: '#EE5D52' },
  { name: '산호', color: '#FF7B6E' },
  { name: '복숭아', color: '#F59A6B' },
  { name: '귤', color: '#F2A93B' },
  { name: '레몬', color: '#E8A80C' },
  { name: '연두', color: '#7CC47F' },
  { name: '말차', color: '#4FAE6A' },
  { name: '민트', color: '#3FB991' },
  { name: '청록', color: '#2BB3B1' },
  { name: '하늘', color: '#5B9CF0' },
  { name: '소다', color: '#4A97E6' },
  { name: '남색', color: '#6C7FE0' },
  { name: '라벤더', color: '#8A75E8' },
  { name: '보라', color: '#9C84EA' },
  { name: '자두', color: '#C77DDB' },
  { name: '분홍', color: '#F07EA6' },
  { name: '딸기우유', color: '#E9658F' },
  { name: '코코아', color: '#A0705A' },
  { name: '모래', color: '#B3A49C' },
  { name: '먹구름', color: '#7D8A96' },
]);

const HEX = /^#[0-9a-f]{6}$/i;

function hslHex(h: number, s: number, l: number): string {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`.toUpperCase();
}

function hueOf(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return Math.round((h * 60 + 360) % 360);
}

/**
 * 색 고르기 버튼. 누르면 기본 색 대화상자 대신 추천 색 · 무지개 막대 · 색 코드 칸이 있는 판이 뜬다.
 * 고르는 즉시 바뀐다(몰리 색도 같이).
 */
export function ColorField({
  value,
  onChange,
  label,
  className,
  tip,
  pressed,
  children,
}: {
  value: string;
  onChange: (color: string) => void;
  /** 버튼과 판의 이름: '테마 색 직접 고르기' */
  label: string;
  className?: string;
  tip?: string;
  /** 추천 버튼과 함께 쓰는 '직접 선택' 버튼: 직접 고른 색이 적용 중이면 눌린 상태로 보인다 */
  pressed?: boolean;
  children?: ReactNode;
}) {
  useLocale();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const done = () => {
    setOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={className}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-pressed={pressed}
        data-tip={tip}
        onClick={() => setOpen((o) => !o)}
      >
        {children}
      </button>
      {open && (
        <Popover
          anchor={buttonRef}
          role="dialog"
          label={label}
          className="color-pop"
          onClose={(reason) => (reason === 'escape' ? done() : setOpen(false))}
        >
          <ColorPanel value={value} onChange={onChange} onDone={done} />
        </Popover>
      )}
    </>
  );
}

function ColorPanel({ value, onChange, onDone }: { value: string; onChange: (color: string) => void; onDone: () => void }) {
  useLocale();
  const [hex, setHex] = useState(value.toUpperCase());
  const [hue, setHue] = useState(() => hueOf(value));
  const gridRef = useRef<HTMLDivElement>(null);
  // 무지개 막대를 끌 때는 화면 갱신 한 번에 한 번만 바꾼다(설정 저장 · 테마 계산이 몰리지 않게)
  const pending = useRef<string | null>(null);
  const frame = useRef(0);
  const changeRef = useRef(onChange);
  useEffect(() => {
    changeRef.current = onChange;
  });
  const flush = () => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    const next = pending.current;
    pending.current = null;
    if (next) changeRef.current(next);
  };
  const schedule = (color: string) => {
    pending.current = color;
    if (!frame.current) frame.current = requestAnimationFrame(flush);
  };
  // 판이 닫히기 직전에 고른 색도 놓치지 않는다
  useEffect(() => flush, []);
  useEffect(() => {
    setHex(value.toUpperCase());
  }, [value]);
  useEffect(() => {
    const grid = gridRef.current;
    (grid?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? grid?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="color-panel">
      <div className="color-grid" ref={gridRef} role="group" aria-label={tr("추천 색")}>
        {PALETTE.map((c) => (
          <button
            key={c.color}
            type="button"
            className="color-swatch"
            style={{ background: c.color }}
            aria-label={c.name}
            aria-pressed={c.color.toLowerCase() === value.toLowerCase()}
            data-tip={c.name}
            onClick={() => {
              pending.current = null;
              onChange(c.color);
              onDone();
            }}
          />
        ))}
      </div>
      <label className="hue-row">
        <span>{tr("무지개에서 고르기")}</span>
        <input
          type="range"
          className="hue-range"
          min={0}
          max={359}
          value={hue}
          aria-valuetext={hslHex(hue, 74, 60)}
          onChange={(e) => {
            const h = Number(e.target.value);
            setHue(h);
            const next = hslHex(h, 74, 60);
            setHex(next);
            schedule(next);
          }}
          onPointerUp={flush}
          onKeyUp={flush}
        />
      </label>
      <div className="hex-row">
        <span className="hex-preview" style={{ background: value }} aria-hidden="true" />
        <input
          className="text-input hex-input"
          aria-label={tr("색 코드")}
          value={hex}
          maxLength={7}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => {
            const text = e.target.value.trim();
            setHex(text);
            const next = text.startsWith('#') ? text : `#${text}`;
            if (HEX.test(next)) {
              pending.current = null;
              onChange(next.toUpperCase());
              setHue(hueOf(next));
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              flush();
              onDone();
            }
          }}
        />
        <button type="button" className="btn small" onClick={() => { flush(); onDone(); }}>
          {tr("완료")}</button>
      </div>
    </div>
  );
}
