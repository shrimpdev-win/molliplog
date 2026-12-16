export type BuiltinCharacterId = 'cat' | 'tomato' | 'pixel';

export const DEFAULT_BUILTIN_CHARACTER: BuiltinCharacterId = 'cat';
export const BUILTIN_CHARACTER_KEY = 'molliplog:builtin-character:v1';

export const BUILTIN_CHARACTERS: readonly { id: BuiltinCharacterId; label: string }[] = [
  { id: 'cat', label: '몰리(기본)' },
  { id: 'tomato', label: '선화 몰리' },
  { id: 'pixel', label: '도트 몰리' },
];

export function isBuiltinCharacterId(value: unknown): value is BuiltinCharacterId {
  return value === 'cat' || value === 'tomato' || value === 'pixel';
}

export function readBuiltinCharacter(): BuiltinCharacterId {
  try {
    const raw = window.localStorage.getItem(BUILTIN_CHARACTER_KEY);
    return isBuiltinCharacterId(raw) ? raw : DEFAULT_BUILTIN_CHARACTER;
  } catch {
    return DEFAULT_BUILTIN_CHARACTER;
  }
}

export function writeBuiltinCharacter(id: BuiltinCharacterId): void {
  try {
    if (id === DEFAULT_BUILTIN_CHARACTER) window.localStorage.removeItem(BUILTIN_CHARACTER_KEY);
    else window.localStorage.setItem(BUILTIN_CHARACTER_KEY, id);
  } catch {
    // Private browsing or full storage should not break in-memory switching.
  }
}
