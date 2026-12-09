import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initializeLanguage } from './i18n/system';
import { isDesktopApp, isMobileDevice, restoreWindowPlacement, trackWindowPlacement } from './lib/platform';
import { unlockAudio } from './lib/sound';
import { StoreProvider } from './state/store';
import { UpdateProvider } from './state/update';
import { CharacterProvider } from './state/characters';
import { SoundProvider } from './state/sounds';
import { BackgroundProvider } from './state/background';
// 동글동글한 글꼴을 앱 안에 넣어 둔다 (인터넷 없이도 보인다. 둘 다 SIL OFL 무료 글꼴)
import './assets/fonts/fonts.css';
import './styles.css';
import './controls.css';
import './settings-layout.css';
import './i18n/language.css';
import './components/MiniBar.css';
import './components/Overview.css';
import './components/BackgroundSettings.css';
import './components/UpdateNotice.css';

document.documentElement.classList.toggle('desktop-window', isDesktopApp);

// 앱을 다시 켜면 지난번 창 위치·크기에서 연다. 복원이 끝난 뒤부터 새 위치를 기록해서,
// 처음 뜰 때의 가운데 위치가 기억된 위치를 덮어쓰지 않게 한다.
if (isDesktopApp) void restoreWindowPlacement().then(() => trackWindowPlacement());

// 브라우저 자동 재생 제한: 첫 클릭 때 오디오를 깨워 두면 타이머가 끝날 때 소리가 난다
window.addEventListener('pointerdown', unlockAudio, { once: true });

// 네이티브 창의 끌기 영역에만 기본 메뉴를 막는다. 본문·입력 칸과 웹에서는
// 선택한 글 복사, 링크 메뉴, 맞춤법 등 브라우저의 편집 기능을 그대로 쓴다.
document.addEventListener('contextmenu', (e) => {
  const el = e.target as HTMLElement | null;
  if (e.shiftKey || el?.closest('input, textarea, [contenteditable="true"]')) return;
  if (isDesktopApp && el?.closest('[data-tauri-drag-region]')) e.preventDefault();
});

// 터치가 가능한 Windows PC도 손가락으로 조작할 수 있게 한다.
const touchPointer = window.matchMedia('(any-pointer: coarse)');
const updateTouch = () => document.documentElement.classList.toggle('touch', isMobileDevice || touchPointer.matches);
updateTouch();
touchPointer.addEventListener('change', updateTouch);

void initializeLanguage().then(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BackgroundProvider><CharacterProvider><SoundProvider><StoreProvider><UpdateProvider>
      <App />
    </UpdateProvider></StoreProvider></SoundProvider></CharacterProvider></BackgroundProvider>
  </StrictMode>,
));
