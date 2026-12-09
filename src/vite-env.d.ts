/// <reference types="vite/client" />

interface Window {
  webkitAudioContext?: typeof AudioContext;
  webkitOfflineAudioContext?: typeof OfflineAudioContext;
}

declare var webkitAudioContext: typeof AudioContext | undefined;
declare var webkitOfflineAudioContext: typeof OfflineAudioContext | undefined;
