import { tr, localized } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useState } from 'react';
import { isDesktopApp } from '../lib/platform';
import { WindowResizeFrame } from './WindowResizeFrame';
import './SettingsView.css';

/** 실제 설정 화면과 같은 열 구성(왼쪽 10개, 오른쪽 3개)으로 두어 불러온 뒤 카드가 옮겨 다니지 않게 한다. */
const sections = localized([
  ['언어', ['앱 언어']],
  ['모양', ['밝기', '전체 글자색', '테마 색']], ['실행', ['시작 모드']], ['배경', ['배경 이미지', '밝기']],
  ['캐릭터', ['캐릭터 선택']], ['사운드', ['사운드팩 선택']], ['미니 모드', ['미니 모드 디자인']], ['사진 저장', ['저장 폴더']],
  ['프로젝트', ['프로젝트 목록']], ['화면 표시', ['핵심 수치', '인사이트']],
  ['목표 · 알림', ['하루 목표', '소리', '알림']],
  ['백업 · 초기화', ['백업 내보내기', '백업 가져오기']], ['동기화', ['구글 드라이브']], ['업데이트', ['현재 버전', '새 버전 자동 확인']],
] as const);
const LEFT_COLUMN = 10;

/** Render known structure immediately. No default values can be edited or saved. */
export function SettingsPlaceholder() {
  useLocale();
  return <section className="card page settings-page settings-placeholder" aria-busy="true" aria-label={tr("설정")} tabIndex={0}>
    <div className="page-head"><h1>{tr("설정")}</h1></div>
    <nav className="settings-navigation" aria-label={tr("설정 바로가기")}><button className="btn settings-navigation-trigger" disabled>{tr("설정 항목 이동")}</button></nav>
    <div className="settings-grid">{[sections.slice(0, LEFT_COLUMN), sections.slice(LEFT_COLUMN)].map((column, index) => <div className="settings-column" key={index}>
      {column.map(([title, labels]) => <div className="panel" key={title}><h2>{title}</h2>{labels.map(label => <div className="field-row" key={label}>
        <span>{label}</span><span className="settings-value-placeholder" aria-hidden="true" />
      </div>)}</div>)}
    </div>)}</div>
  </section>;
}

export function BootFrame() {
  useLocale();
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => { const changed = () => setHash(window.location.hash); window.addEventListener('hashchange', changed); return () => window.removeEventListener('hashchange', changed); }, []);
  const settings = hash === '#settings';
  return <div className="app boot-frame">
    <header className={'titlebar' + (isDesktopApp ? ' native-titlebar' : '')} data-tauri-drag-region><div className="tb-left" data-tauri-drag-region><span className="tb-name">{tr("몰입로그")}</span></div></header>
    <div className="frame"><nav className="rail" aria-label={tr("메뉴")}><a className="rail-btn" href="#timer">{tr("타이머")}</a><a className="rail-btn" href="#log">{tr("기록")}</a><a className="rail-btn bottom" href="#settings">{tr("설정")}</a></nav>
      <main className="content">{settings ? <SettingsPlaceholder /> : <section className="card page" aria-busy="true"><div className="page-head"><h1>{hash === '#log' || hash === '#stats' ? tr("기록") : tr("몰입로그")}</h1></div><span className="settings-value-placeholder" aria-hidden="true" /></section>}</main>
    </div>
    <nav className="tabbar" aria-label={tr("메뉴")}><a className="tab-btn" href="#timer">{tr("타이머")}</a><a className="tab-btn" href="#log">{tr("기록")}</a><a className="tab-btn" href="#settings">{tr("설정")}</a></nav>
    <WindowResizeFrame />
  </div>;
}
