import { invoke } from '@tauri-apps/api/core';
import { applyLanguage, setSystemLanguages, type Language } from './index';

const native = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export async function refreshSystemLanguage() {
  if (!native()) return;
  try {
    const locale = await invoke<string | null>('system_locale');
    setSystemLanguages(locale ? [locale] : undefined);
  } catch { setSystemLanguages(undefined); }
}

export async function initializeLanguage() {
  await refreshSystemLanguage();
  applyLanguage('system');
}

export function updateNativeLanguage(language: Language) {
  const locale = applyLanguage(language);
  if (native()) void invoke('update_native_language', { locale }).catch(error => console.warn('[language]', error));
}
