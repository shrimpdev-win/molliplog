import translations from './messages.json' with { type: 'json' };

export type Locale = 'ko' | 'en' | 'ja' | 'zh';
export type Language = 'system' | Locale;
export const LANGUAGES: readonly Language[] = ['system', 'ko', 'en', 'ja', 'zh'];
const listeners = new Set<() => void>();
let current: Locale = 'ko';
let systemLanguages: readonly string[] | undefined;
const catalog: Record<string, Partial<Record<Locale, string>>> = translations;

export function resolveLocale(language: unknown, system: readonly string[] = []): Locale {
  if (language !== 'system' && LANGUAGES.includes(language as Language)) return language as Locale;
  const primary = (system[0] ?? 'en').toLowerCase().replaceAll('_', '-').split('-')[0];
  return primary === 'ko' || primary === 'en' || primary === 'ja' || primary === 'zh' ? primary : 'en';
}
export const getLocale = () => current;
export const getIntlLocale = () => ({ ko: 'ko-KR', en: 'en-US', ja: 'ja-JP', zh: 'zh-CN' })[current];
export function setLocale(locale: Locale) {
  if (current === locale) return;
  current = locale;
  for (const listener of listeners) listener();
}
export function applyLanguage(language: Language = 'system') {
  const system = systemLanguages ?? (typeof navigator === 'undefined' ? [] : navigator.languages);
  const locale = resolveLocale(language, system);
  setLocale(locale);
  if (typeof document !== 'undefined') document.documentElement.lang = getIntlLocale();
  return locale;
}
export function setSystemLanguages(languages: readonly string[] | undefined) { systemLanguages = languages; }
export const subscribeLocale = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Source messages stay readable; values are interpolated once and never interpreted as markup. */
export function tr(message: string, ...values: (string | number | null | undefined)[]): string {
  const translated = current === 'ko' ? message : catalog[message]?.[current] ?? catalog[message]?.en ?? message;
  return translated.replace(/\{(\d+)\}/g, (token, index: string) => Number(index) < values.length ? String(values[Number(index)] ?? '') : token);
}

const errorTemplates = Object.keys(catalog).filter(key => /\{\d+\}/.test(key)).map(key => {
  const slots: number[] = [];
  const pattern = key.split(/(\{\d+\})/).map(part => {
    if (/^\{\d+\}$/.test(part)) { slots.push(Number(part.slice(1, -1))); return '([\\s\\S]*?)'; }
    return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  return { key, slots, pattern: new RegExp(`^${pattern}$`) };
});

/** Localize known native diagnostics without translating paths or user-entered values. */
export function translateError(message: string): string {
  if (current === 'ko' || catalog[message]) return tr(message);
  for (const { key, slots, pattern } of errorTemplates) {
    const match = pattern.exec(message);
    if (match) {
      const values: string[] = [];
      slots.forEach((slot, index) => { values[slot] = match[index + 1]; });
      return tr(key, ...values);
    }
  }
  return message;
}

/** Static UI option tables resolve their labels on access, including after a language change. */
export function localized<T extends object>(value: T): T {
  const cache = new WeakMap<object, object>();
  const wrap = (item: object): object => {
    const existing = cache.get(item); if (existing) return existing;
    const proxy = new Proxy(item, { get(target, key, receiver) {
      const result: unknown = Reflect.get(target, key, receiver);
      return typeof result === 'string' ? tr(result) : result && typeof result === 'object' ? wrap(result) : result;
    } });
    cache.set(item, proxy); return proxy;
  };
  return wrap(value) as T;
}
