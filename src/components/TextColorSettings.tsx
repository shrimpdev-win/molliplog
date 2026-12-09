import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { preferredThemeForText, textContrastOnTheme } from '../lib/theme';
import { useStore } from '../state/store';
import { ColorField } from './ColorField';

const PRESETS = ['', '#FFFFFF', '#20242C', '#F4E4C1'];

export function TextColorSettings() {
  useLocale();
  const { state, dispatch, dark } = useStore();
  const color = state.settings.textColor ?? '';
  const custom = color !== '' && !PRESETS.includes(color.toUpperCase());
  // 직접 고른 색이 지금 바탕에서 본문 대비(4.5:1)에 못 미치면 알려 준다
  const lowContrast = custom && textContrastOnTheme(color, dark) < 4.5;
  const choose = (textColor: string) => dispatch({ type: 'settings', patch: {
    textColor,
    ...(textColor ? { theme: preferredThemeForText(textColor) } : {}),
  } });
  return <div className="field-col text-color-settings">
    <span className="lbl">{tr("전체 글자색")}</span>
    <div className="text-color-options" role="group" aria-label={tr("전체 글자색")}>
      {[['', tr("자동")], ['#FFFFFF', tr("흰색")], ['#20242C', tr("검정")], ['#F4E4C1', tr("크림")]].map(([value, label]) =>
        <button key={label} type="button" className="swatch-chip" aria-pressed={color.toUpperCase() === value} onClick={() => choose(value)}>
          {value && <span className="swatch" style={{ background: value }} aria-hidden="true" />}{label}
        </button>)}
      <ColorField className={'swatch-chip' + (custom ? ' custom' : '')} pressed={custom} label={tr("글자색 직접 고르기")}
        value={color || (dark ? '#FFFFFF' : '#20242C')} onChange={choose}>
        <span className="swatch" style={{ background: color || 'var(--ink)' }} aria-hidden="true" />{tr("직접 선택")}</ColorField>
    </div>
    {lowContrast && <p className="settings-error text-color-warning" role="status">
      {tr("선택한 글자색은 배경과 대비가 낮아 읽기 어려울 수 있어요.")}</p>}
    <small className="muted">{tr("모든 화면에 적용하며, 글자색에 맞춰 바탕 밝기도 함께 조정합니다.")}</small>
  </div>;
}
