import { afterEach, describe, expect, it } from 'vitest';
import { getIntlLocale, localized, resolveLocale, setLocale, tr, translateError } from '../src/i18n';
import messages from '../src/i18n/messages.json' with { type: 'json' };
import { initialData } from '../src/state/defaults';
import { assertBackup, validateBackup } from '../src/lib/storage';
import { dateLabel, durationKo, MIN, shortDate, weekdayLabel } from '../src/lib/time';

afterEach(() => setLocale('ko'));

describe('language resolution', () => {
  it.each([['ko-KR', 'ko'], ['en-GB', 'en'], ['ja-JP', 'ja'], ['zh-CN', 'zh'], ['zh-Hant-TW', 'zh'], ['ZH_hk', 'zh'], ['fr-FR', 'en']])('%s uses %s', (system, expected) => {
    expect(resolveLocale('system', [system])).toBe(expected);
  });
  it('honors explicit choices and uses English for an unavailable or unsupported system language', () => {
    expect(resolveLocale('ja', ['ko-KR'])).toBe('ja');
    expect(resolveLocale(undefined, [])).toBe('en');
    expect(resolveLocale('system', ['de-DE', 'ko-KR'])).toBe('en');
  });
});

it('has complete translations and preserves every interpolation slot', () => {
  const slots = (text: string) => [...text.matchAll(/\{\d+\}/g)].map(match => match[0]).sort().join(',');
  const problems: string[] = [];
  for (const [source, values] of Object.entries(messages)) {
    const expectedSlots = slots(source);
    for (const locale of ['en', 'ja', 'zh'] as const) {
      const value = values[locale];
      if (!value?.trim()) problems.push(`empty ${locale}: ${source}`);
      else {
        if (slots(value) !== expectedSlots) problems.push(`slots ${locale}: ${source} => ${value}`);
        if (/\[\s*ML\s*\d+/i.test(value)) problems.push(`placeholder ${locale}: ${source} => ${value}`);
      }
    }
  }
  expect(problems).toEqual([]);
});

it('resolves static labels again without mutating values or evaluating interpolated text', () => {
  const source = [{ id: 'settings', label: '설정' }];
  const options = localized(source);
  setLocale('en'); expect(options[0].label).toBe('Settings');
  setLocale('ja'); expect(options[0].label).toBe('設定');
  expect(source[0].label).toBe('설정');
  expect(options[0].id).toBe('settings');
  expect(tr('{0}분', '{1}<script>')).toBe('{1}<script>分');
  expect(tr('{0}분', undefined)).toBe('分');
});

it('keeps old backups and user content intact while validating language preferences', () => {
  const data = initialData(); delete data.settings.language;
  data.projects[0].name = '설정'; data.timers[0].name = '내 작업 日本語';
  setLocale('en');
  expect(() => assertBackup(data)).not.toThrow();
  const loaded = validateBackup(data);
  expect(loaded.settings.language).toBe('system');
  expect(loaded.projects[0].name).toBe('설정');
  expect(loaded.timers[0].name).toBe('내 작업 日本語');
  for (const language of ['system', 'ko', 'en', 'ja', 'zh'] as const) {
    data.settings.language = language;
    expect(validateBackup(data).settings.language).toBe(language);
  }
  expect(() => assertBackup({ ...data, settings: { ...data.settings, language: 'invalid' } })).toThrow();
});

it('formats dates and durations in the active language without changing timestamp boundaries', () => {
  const date = new Date(2026, 10, 17, 12).getTime();
  setLocale('en');
  expect(getIntlLocale()).toBe('en-US');
  expect(weekdayLabel(2)).toBe('Tue');
  expect(shortDate(date)).toBe('Nov 17');
  expect(dateLabel(date)).toContain('Tuesday');
  expect(durationKo(65 * MIN)).toBe('1 h 5 min');
  setLocale('ja'); expect(weekdayLabel(2)).toBe('火');
  setLocale('zh'); expect(weekdayLabel(2)).toBe('周二');
  expect(durationKo(65 * MIN)).toBe('1小时5分钟');
});

it('translates native diagnostics while preserving the embedded OS details', () => {
  setLocale('en');
  expect(translateError('캡처를 저장하지 못했어요: C:\\사진\\denied')).toContain('C:\\사진\\denied');
  expect(translateError('캡처를 저장하지 못했어요: C:\\사진\\denied')).not.toContain('저장하지');
  expect(translateError('Unknown OS diagnostic')).toBe('Unknown OS diagnostic');
});

it('fixes known mistranslations and retains ShrimpDev release link wording', () => {
  setLocale('zh');
  expect(tr("'{0}' 캐릭터를 지울까요?", '별이')).not.toMatch(/字符|文字/);
  expect(tr("'{0}' 캐릭터를 지울까요?", '별이')).toContain('角色');
  expect(tr("그림을 모두 읽지 못했어요. 편집 창을 닫고 다시 열어 주세요.")).toContain('加载');
  setLocale('ja');
  expect(tr("지금 쓰는 캐릭터예요. 지우면 몰리로 돌아가요.")).toBe('現在使用中のキャラクターです。削除するとモリーに戻ります。');
  expect(tr("그림을 모두 읽지 못했어요. 편집 창을 닫고 다시 열어 주세요.")).toContain('画像');
  setLocale('en');
  expect(tr("무입력 자동 정지")).toBe('Idle auto-pause');
  expect(tr("개발새우에서 받기")).toBe('Get on ShrimpDev');
});
