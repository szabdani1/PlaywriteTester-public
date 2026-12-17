// Light or dark: the system setting, or the one chosen in the app.
import { useSyncExternalStore } from 'react';

export type AppTheme = 'dark' | 'light';

const media = () => matchMedia('(prefers-color-scheme: light)');

/** The theme in effect: the explicit toggle (html[data-theme]) or else the system setting. */
export function currentTheme(): AppTheme {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === 'light' || explicit === 'dark') return explicit;
  return media().matches ? 'light' : 'dark';
}

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const mq = media();
  mq.addEventListener('change', onChange);
  return () => {
    observer.disconnect();
    mq.removeEventListener('change', onChange);
  };
}

/** Re-renders when the app theme changes (toggle or system). */
export function useAppTheme(): AppTheme {
  return useSyncExternalStore(subscribe, currentTheme);
}
