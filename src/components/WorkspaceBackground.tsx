import { useEffect, useRef, type CSSProperties } from 'react';
import { resolveBackgroundPaint } from '../lib/background';
import { contrast } from '../lib/theme';
import { useBackground } from '../state/background';
import { useStore } from '../state/store';

type ArtworkScopeEntry = { artwork: boolean; scheme: 'dark' | 'light' };
const artworkScopes = new Map<symbol, ArtworkScopeEntry>();

function syncDocumentArtworkScope() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  let activeScheme: 'dark' | 'light' | null = null;
  for (const entry of artworkScopes.values()) {
    if (entry.artwork) activeScheme = entry.scheme;
  }
  if (activeScheme) {
    root.dataset.artwork = 'true';
    root.dataset.artworkScheme = activeScheme;
  } else {
    delete root.dataset.artwork;
    delete root.dataset.artworkScheme;
  }
}

export function resolveEffectiveDark(dark: boolean, textColor?: string): boolean {
  if (textColor && /^#[0-9a-f]{6}$/i.test(textColor)) {
    return contrast(textColor, '#10141D') > contrast(textColor, '#F5F6FA');
  }
  return dark;
}

/** Main window, mini windows and their previews share one saved appearance. */
export function useBackgroundAppearance() {
  const { prefs, url } = useBackground();
  const { state, dark } = useStore();
  const scopeId = useRef<symbol | null>(null);
  if (!scopeId.current) scopeId.current = Symbol('artwork-scope');

  const enabled = prefs.preset !== 'default' && (prefs.preset !== 'image' || Boolean(url));
  const artwork = enabled && prefs.preset === 'image';
  const userText = /^#[0-9a-f]{6}$/i.test(state.settings.textColor ?? '') ? state.settings.textColor : '';
  const ink = userText || '#F5F6FA';
  const darkArtwork = contrast(ink, '#10141D') > contrast(ink, '#F5F6FA');
  const artworkScheme: 'dark' | 'light' = darkArtwork ? 'dark' : 'light';
  const effectiveDark = resolveEffectiveDark(dark, userText);
  const paint = prefs.preset === 'image' && url
    ? `url("${url}") center / ${prefs.imageFit} no-repeat`
    : resolveBackgroundPaint(prefs.preset, effectiveDark);

  useEffect(() => {
    const id = scopeId.current!;
    artworkScopes.set(id, { artwork, scheme: artworkScheme });
    syncDocumentArtworkScope();
    return () => {
      artworkScopes.delete(id);
      syncDocumentArtworkScope();
    };
  }, [artwork, artworkScheme]);

  return {
    enabled,
    artwork,
    artworkScheme,
    effectiveDark,
    paint,
    style: {
      '--workspace-paint': paint,
      '--background-brightness': prefs.brightness / 100,
      '--card-opacity': `${prefs.opacity}%`,
      '--workspace-opacity': prefs.preset === 'image' ? prefs.imageStrength / 100 : 1,
      '--workspace-blur': prefs.preset === 'image' && prefs.imageStrength > 0 ? `${(100 - prefs.imageStrength) / 12}px` : '0px',
      '--art-ink': ink,
      '--art-danger': darkArtwork ? '#ff9a8f' : '#b8322a',
      '--art-scheme': artworkScheme,
      '--art-base': darkArtwork ? '#080B12' : '#F5F6FA',
      '--art-edge': darkArtwork ? '#FFFFFF' : '#10141D',
      '--art-shade': `${prefs.shade ?? 60}%`,
    } as CSSProperties,
  };
}

export function WorkspaceBackground() {
  const { prefs } = useBackground();
  return (
    <div
      className="workspace-background"
      data-fit={prefs.preset === 'image' ? prefs.imageFit : undefined}
      aria-hidden="true"
    />
  );
}
