import { tr, type Language } from '../i18n';
import { useLocale } from '../i18n/react';
import { useStore } from '../state/store';
import { Select } from './Select';

export function LanguageSettings() {
  useLocale();
  const { state, dispatch } = useStore();
  return <section className="panel language-settings" aria-labelledby="language-settings">
    <h2 id="language-settings">{tr('언어')}</h2>
    <Select label={tr('앱 언어')} value={state.settings.language ?? 'system'}
      onChange={language => dispatch({ type: 'settings', patch: { language: language as Language } })}
      options={[
        { value: 'system', label: tr('시스템 언어') },
        { value: 'ko', label: '한국어' },
        { value: 'en', label: 'English' },
        { value: 'ja', label: '日本語' },
        { value: 'zh', label: '简体中文' },
      ]} />
    <p className="muted">{tr('시스템 언어를 따르거나 사용할 언어를 직접 선택하세요.')}</p>
  </section>;
}
