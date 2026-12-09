import { describe, expect, it } from 'vitest';
import { contrast, isTextReadable, preferredThemeForText, textContrastOnTheme, themeVars } from '../src/lib/theme';
import { ACCENTS, DEFAULT_SETTINGS, initialData, withCuteDefaults } from '../src/state/defaults';
import { sanitize, validateBackup } from '../src/lib/storage';

const CUSTOM = ['#000000', '#FFFFFF', '#FFFF00', '#123456', '#7FFFD4'];
const TEXT_COLORS = ['', '#FFFFFF', '#20242C', '#F4E4C1', '#BBDDFF'];

describe('themeVars', () => {
  it('applies a chosen text color to headings and secondary text, and allows automatic restoration', () => {
    const custom = themeVars('#EE5D52', true, '#DDEEFF');
    for (const key of ['--user-text', '--ink', '--ink-2', '--sub', '--muted', '--sky-text', '--butter-text']) expect(custom[key]).toBe('#DDEEFF');
    expect(themeVars('#EE5D52', true, '')).not.toHaveProperty('--user-text');
    expect(themeVars('#EE5D52', true, 'url(invalid)')).not.toHaveProperty('--user-text');
  });
  it('keeps accent text and on-accent colors computed instead of overwriting them with the text color', () => {
    const auto = themeVars('#EE5D52', true);
    const custom = themeVars('#EE5D52', true, '#DDEEFF');
    expect(custom['--accent-text']).toBe(auto['--accent-text']);
    // 기본 토마토는 흰 글자가 원래 값이라 흰색 글자색 선택에서도 시작 버튼 글자가 흰색이다
    expect(themeVars('#EE5D52', true, '#FFFFFF')['--on-strong']).toBe('#FFFFFF');
    expect(themeVars('#EE5D52', true, '#FFFFFF')['--on-accent']).toBe('#FFFFFF');
    // 밝은 강조색 위 흰 글자는 거부하고 진한 글자를 유지한다
    expect(themeVars('#F5C451', true, '#FFFFFF')['--on-strong']).not.toBe('#FFFFFF');
  });
  it('never applies unreadable text colors (white on light, black on dark)', () => {
    expect(themeVars('#EE5D52', false, '#FFFFFF')).not.toHaveProperty('--ink');
    expect(themeVars('#EE5D52', true, '#20242C')).not.toHaveProperty('--ink');
    expect(themeVars('#EE5D52', false, '#20242C')['--ink']).toBe('#20242C');
    expect(themeVars('#EE5D52', true, '#FFFFFF')['--ink']).toBe('#FFFFFF');
  });
  it('judges text readability against both the surface and the background', () => {
    expect(isTextReadable('#FFFFFF', false)).toBe(false);
    expect(isTextReadable('#FFFFFF', true)).toBe(true);
    expect(isTextReadable('#20242C', true)).toBe(false);
    expect(isTextReadable('#20242C', false)).toBe(true);
    expect(isTextReadable('invalid', false)).toBe(false);
    expect(preferredThemeForText('#FFFFFF')).toBe('dark');
    expect(preferredThemeForText('#BBDDFF')).toBe('dark');
    expect(preferredThemeForText('#20242C')).toBe('light');
    expect(textContrastOnTheme('#FFFFFF', false)).toBeLessThan(1.1);
    expect(textContrastOnTheme('#20242C', false)).toBeGreaterThan(10);
  });
  it('provides portal overlay tokens for both artwork schemes', () => {
    const v = themeVars('#EE5D52', false, '#FFFFFF');
    expect(v['--ov-dark-ink']).toBe('#FFFFFF');
    expect(v).not.toHaveProperty('--ov-light-ink');
    expect(contrast(v['--ov-dark-accent-text'], v['--ov-dark-accent-soft'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(v['--ov-light-accent-text'], v['--ov-light-accent-soft'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(v['--ov-dark-focus'], '#26201E')).toBeGreaterThanOrEqual(3);
    expect(contrast(v['--ov-light-focus'], '#FFFFFF')).toBeGreaterThanOrEqual(3);
  });
  it('retains text colors through backup and sanitization while accepting older settings', () => {
    const data = initialData();
    expect(validateBackup(data).settings.textColor).toBeUndefined();
    for (const textColor of ['#FFFFFF', '#123456', '']) {
      data.settings.textColor = textColor;
      expect(validateBackup(JSON.parse(JSON.stringify(data))).settings.textColor).toBe(textColor);
    }
    data.settings.textColor = 'invalid';
    expect(() => validateBackup(data)).toThrow();
    expect(sanitize(data).settings.textColor).toBeUndefined();
  });
  for (const color of [...ACCENTS.map((a) => a.color), ...CUSTOM]) {
    for (const dark of [false, true]) {
      for (const textColor of TEXT_COLORS) {
        it(`${color} ${dark ? '다크' : '라이트'} 글자색 ${textColor || '자동'}: 글자와 버튼 색이 바탕과 충분히 대비된다`, () => {
          const v = themeVars(color, dark, textColor);
          const surface = dark ? '#2E2624' : '#FFFFFF';
          expect(contrast(v['--accent-text'], v['--accent-soft'])).toBeGreaterThanOrEqual(4.5);
          expect(contrast(v['--accent-text'], surface)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(v['--on-strong'], v['--accent-strong'])).toBeGreaterThanOrEqual(4.5);
          expect(contrast(v['--on-heat3'], v['--heat3'])).toBeGreaterThanOrEqual(4.5);
          // 큰 시작 버튼(24px 글자)은 3:1 이면 된다
          expect(contrast(v['--on-accent'], v['--accent'])).toBeGreaterThanOrEqual(3);
          for (const around of [surface, dark ? '#342B29' : '#FFF9F5', v['--bg'], v['--accent-soft'], v['--accent-softer']]) {
            expect(contrast(v['--focus'], around)).toBeGreaterThanOrEqual(3);
          }
          // 읽을 수 없는 글자색(라이트+흰색, 다크+검정)도 본문은 바탕과 4.5:1 이상이 된다
          const ink = v['--ink'] ?? (dark ? '#F6ECE7' : '#4A3530');
          expect(contrast(ink, v['--bg'])).toBeGreaterThanOrEqual(textColor && v['--ink'] ? 3 : 4.5);
          expect(contrast(ink, surface)).toBeGreaterThanOrEqual(3);
        });
      }
    }
  }
});

describe('withCuteDefaults', () => {
  it('처음 버전 기본색만 새 기본색으로 바꾸고, 고른 색은 그대로 둔다', () => {
    const data = initialData();
    data.settings.accent = '#d13438';
    data.projects[0].color = '#2563EB';
    data.projects[1].color = '#123456';
    const out = withCuteDefaults(data);
    expect(out.settings.accent).toBe(DEFAULT_SETTINGS.accent);
    expect(out.projects[0].color).toBe('#5B9CF0');
    expect(out.projects[1].color).toBe('#123456');
  });

  it('사용자가 고른 테마 색은 바꾸지 않는다', () => {
    const data = initialData();
    data.settings.accent = '#4A97E6';
    expect(withCuteDefaults(data).settings.accent).toBe('#4A97E6');
  });
});
