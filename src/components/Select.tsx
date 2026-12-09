import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Icon } from './Icon';
import { Popover, isTouchUi, useToggleTrigger, type CloseReason } from './Popover';

export interface SelectOption {
  value: string;
  label: string;
  /** 프로젝트처럼 색이 있는 항목은 앞에 동그라미를 그린다 */
  color?: string;
}

/**
 * 기본 <select> 는 값 · 이름표 · 글자 찾기를 위해 그대로 두고, 펼친 목록만 직접 그린다.
 * 누르면 브라우저 기본 목록 대신 둥근 목록이 칸 아래에 뜬다.
 */
export function Select({
  id,
  value,
  onChange,
  options,
  label,
  className,
  disabled = false,
  onRemove,
  removeLabel,
  footer,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  /** 따로 <label> 이 없을 때 읽어 줄 이름 */
  label?: string;
  className?: string;
  disabled?: boolean;
  /** 주면 항목마다 휴지통 버튼이 생기고, 오른쪽 체크 표시는 없앤다(고른 항목은 글자색으로 구분). */
  onRemove?: (value: string) => void;
  removeLabel?: (option: SelectOption) => string;
  /** 목록 맨 아래의 동작 항목. 예: 새 프로젝트 */
  footer?: { label: string; onClick: () => void };
}) {
  useLocale();
  const wrapRef = useRef<HTMLSpanElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const current = options.find((o) => o.value === value);
  const unavailable = disabled || options.length === 0;
  useEffect(() => { if (unavailable) setOpen(false); }, [unavailable]);

  const close = (reason: CloseReason | 'pick') => {
    setOpen(false);
    if ((reason === 'escape' || reason === 'pick') && !isTouchUi()) selectRef.current?.focus({ preventScroll: true });
  };
  const closeForAction = () => {
    selectRef.current?.focus({ preventScroll: true });
    setOpen(false);
  };
  const trigger = useToggleTrigger(() => setOpen((o) => !o), unavailable);

  return (
    <span
      ref={wrapRef}
      className={'select' + (className ? ` ${className}` : '') + (unavailable ? ' disabled' : '')}
      data-open={open || undefined}
      {...trigger}
    >
      {current?.color && <span className="dot" style={{ background: current.color }} aria-hidden="true" />}
      <select
        ref={selectRef}
        id={id}
        className="select-native"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        value={value}
        disabled={unavailable}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (['Enter', ' ', 'ArrowDown', 'ArrowUp', 'F4'].includes(e.key)) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="chevronDown" size={14} strokeWidth={2.4} />
      {open && !unavailable && (
        <Listbox
          id={listId}
          anchor={wrapRef}
          options={options}
          value={value}
          label={label ?? selectRef.current?.labels?.[0]?.textContent ?? undefined}
          onPick={(next) => {
            close('pick');
            if (next !== value) onChange(next);
          }}
          onClose={close}
          onTab={() => {
            setOpen(false);
            // Let the browser continue from the real select in document order.
            selectRef.current?.focus({ preventScroll: true });
          }}
          onRemove={onRemove && ((next) => { closeForAction(); onRemove(next); })}
          removeLabel={removeLabel}
          footer={footer && { label: footer.label, onClick: () => { closeForAction(); footer.onClick(); } }}
        />
      )}
    </span>
  );
}

function Listbox({
  id,
  anchor,
  options,
  value,
  label,
  onPick,
  onClose,
  onTab,
  onRemove,
  removeLabel,
  footer,
}: {
  onRemove?: (value: string) => void;
  removeLabel?: (option: SelectOption) => string;
  footer?: { label: string; onClick: () => void };
  id: string;
  anchor: RefObject<HTMLElement | null>;
  options: SelectOption[];
  value: string;
  label?: string;
  onPick: (value: string) => void;
  onClose: (reason: CloseReason) => void;
  onTab: () => void;
}) {
  useLocale();
  const listRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLButtonElement>(null);
  const [activeValue, setActiveValue] = useState(value);
  // A refresh may remove or reorder the highlighted option while the list is open.
  const found = options.findIndex(o => o.value === activeValue);
  const active = found >= 0 ? found : Math.max(0, options.findIndex(o => o.value === value));
  const typed = useRef({ text: '', at: 0 });

  const reveal = (index: number) =>
    requestAnimationFrame(() => listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' }));

  // 처음 열 때 한 번: 목록에 포커스를 주고 고른 항목을 보이게
  useEffect(() => {
    listRef.current?.focus({ preventScroll: true });
    reveal(active);
  }, []);

  const move = (index: number) => {
    const next = Math.max(0, Math.min(options.length - 1, index));
    setActiveValue(options[next]?.value ?? '');
    reveal(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        move(active + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (e.altKey && options[active]) onPick(options[active].value);
        else move(active - 1);
        break;
      case 'Home':
      case 'PageUp':
        e.preventDefault();
        move(e.key === 'Home' ? 0 : active - 5);
        break;
      case 'End':
      case 'PageDown':
        e.preventDefault();
        move(e.key === 'End' ? options.length - 1 : active + 5);
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (options[active]) onPick(options[active].value);
        break;
      case 'Delete':
        if (onRemove && options[active]) { e.preventDefault(); onRemove(options[active].value); }
        break;
      case 'Tab':
        e.stopPropagation();
        if (!e.shiftKey && footerRef.current) {
          e.preventDefault();
          footerRef.current.focus();
        } else onTab();
        break;
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          // 글자를 치면 그 글자로 시작하는 항목으로 간다
          e.preventDefault();
          const now = Date.now();
          const text = (now - typed.current.at < 700 ? typed.current.text : '') + e.key.toLowerCase();
          typed.current = { text, at: now };
          const from = text.length === 1 ? active + 1 : active;
          for (let i = 0; i < options.length; i++) {
            const index = (from + i) % options.length;
            if (options[index].label.toLowerCase().startsWith(text)) {
              move(index);
              break;
            }
          }
        }
    }
  };

  return (
    <Popover anchor={anchor} onClose={onClose} matchWidth className="listbox-pop" role="region" label={label ?? tr("목록")}>
      <div
        ref={listRef}
        id={id}
        className="listbox"
        role="listbox"
        aria-label={label}
        tabIndex={-1}
        aria-activedescendant={options[active] ? `${id}-${active}` : undefined}
        onKeyDown={onKeyDown}
      >
        {options.map((o, i) => (
          <div
            key={o.value}
            id={`${id}-${i}`}
            data-index={i}
            role="option"
            aria-selected={o.value === value}
            className={'option' + (i === active ? ' active' : '')}
            onPointerMove={() => {
              if (i !== active) setActiveValue(o.value);
            }}
            onClick={() => onPick(o.value)}
          >
            {o.color && <span className="dot" style={{ background: o.color }} aria-hidden="true" />}
            <span className="option-label">{o.label}</span>
            {onRemove ? (
              <span
                className="option-remove"
                aria-hidden="true"
                title={removeLabel?.(o) ?? tr("{0} 삭제", o.label)}
                onClick={(e) => { e.stopPropagation(); onRemove(o.value); }}
              >
                <Icon name="trash" size={14} />
              </span>
            ) : o.value === value && (
              <span className="option-check" aria-hidden="true">
                <Icon name="check" size={14} strokeWidth={3} />
              </span>
            )}
          </div>
        ))}
      </div>
      {footer && (
        <button ref={footerRef} type="button" className="option option-footer" onClick={footer.onClick}
          onKeyDown={(e) => {
            if (e.key !== 'Tab') return;
            e.stopPropagation();
            if (e.shiftKey) {
              e.preventDefault();
              listRef.current?.focus();
            } else onTab();
          }}>
          <Icon name="plus" size={14} strokeWidth={2.6} />
          <span className="option-label">{footer.label}</span>
        </button>
      )}

    </Popover>
  );
}
