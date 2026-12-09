import { useLayoutEffect, useSyncExternalStore } from 'react';
import { getLocale, subscribeLocale, type Language } from './index';
import { refreshSystemLanguage, updateNativeLanguage } from './system';

export const useLocale = () => useSyncExternalStore(subscribeLocale, getLocale, getLocale);

export function useAppLanguage(language: Language = 'system') {
  useLayoutEffect(() => {
    updateNativeLanguage(language);
    let alive = true;
    const refresh = () => { if (language === 'system') void refreshSystemLanguage().then(() => { if (alive) updateNativeLanguage(language); }); };
    window.addEventListener('languagechange', refresh);
    window.addEventListener('focus', refresh);
    return () => { alive = false; window.removeEventListener('languagechange', refresh); window.removeEventListener('focus', refresh); };
  }, [language]);
}
