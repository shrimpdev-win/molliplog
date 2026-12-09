import { tr, localized } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from './Icon';
import { Popover } from './Popover';

/** 좁은 창(한 줄 배치)에서 화면에 나오는 순서와 같게 둔다. */
const sections = localized([
  ['language-settings', '언어'],
  ['appearance-settings', '모양'], ['startup-settings', '실행'], ['background-settings', '배경'],
  ['character-settings-title', '캐릭터'], ['sound-settings-title', '사운드'], ['mini-layout-settings', '미니 모드'],
  ['capture-settings', '사진 저장'], ['project-settings', '프로젝트'], ['shortcut-settings', '단축키'],
  ['display-settings', '화면 표시'], ['notification-settings', '목표 · 알림'],
  ['backup-transfer', '백업 · 초기화'], ['drive-sync', '동기화'], ['update-settings', '업데이트'],
]);

/** 고정 바로가기 바로 아래(또는 그 위)에 제목이 닿은 섹션 중 가장 아래 것을 현재 위치로 본다. */
function currentSection(nav: HTMLElement): string | null {
  const limit = nav.getBoundingClientRect().bottom + 16;
  const scroller = nav.closest<HTMLElement>('.settings-page');
  const atEnd = scroller ? scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2 : false;
  let best: { id: string; top: number } | null = null;
  for (const [id] of sections) {
    const section = document.getElementById(id);
    if (!section) continue;
    const top = (section.querySelector('h2') ?? section).getBoundingClientRect().top;
    // 끝까지 내리면 마지막 섹션 제목이 위에 닿지 못하므로 화면 안에 보이는 것까지 인정한다
    const reached = top <= limit || (atEnd && top < window.innerHeight);
    if (reached && (!best || top >= best.top)) best = { id, top };
  }
  return best?.id ?? sections[0]?.[0] ?? null;
}

export function SettingsNavigation() {
  useLocale();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);
  const nav = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => { if (open) panel.current?.querySelector('button')?.focus({ preventScroll: true }); }, [open]);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      if (nav.current) setCurrent(currentSection(nav.current));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    document.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
    };
  }, []);
  const close = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }); };
  const jump = (targetId: string) => {
    setOpen(false);
    requestAnimationFrame(() => {
      const section = document.getElementById(targetId);
      if (!section) return;
      const target = section.querySelector<HTMLElement>('h2') ?? section;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
      setCurrent(targetId);
    });
  };
  const currentLabel = sections.find(([targetId]) => targetId === current)?.[1];
  return <nav ref={nav} className="settings-navigation" aria-label={tr("설정 바로가기")}>
    <button ref={trigger} className="btn settings-navigation-trigger" aria-label={tr("설정 항목 이동")} aria-expanded={open} aria-controls={open ? id : undefined}
      aria-haspopup="dialog" onClick={() => setOpen(value => !value)}>
      <span className="settings-navigation-label" aria-hidden="true">
        <span>{tr("설정 항목 이동")}</span>
        {currentLabel && <span className="settings-navigation-current">{currentLabel}</span>}
      </span>
      <Icon name="chevronDown" size={14} />
    </button>
    {open && <Popover anchor={trigger} role="dialog" label={tr("설정 항목")} matchWidth consumeOutsideClick={false}
      className="settings-navigation-popover" onClose={reason => { setOpen(false); if (reason === 'escape') trigger.current?.focus({ preventScroll: true }); }}>
      <div ref={panel} id={id} className="settings-navigation-options">
        {sections.map(([targetId, label]) => <button key={targetId} className="btn small" aria-current={current === targetId ? 'location' : undefined} onClick={() => jump(targetId)}>{label}</button>)}
        <button className="text-btn settings-navigation-close" onClick={close}>{tr("닫기")}</button>
      </div>
    </Popover>}
  </nav>;
}
