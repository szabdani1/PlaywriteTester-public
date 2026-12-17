// What the app remembers in this browser (the last devices, panel sizes, card
// sizes…): localStorage, read and written so that a browser without it (or
// with it full) just doesn't remember.

export function loadPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function savePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* not available: not remembered */
  }
}

/** A remembered value stored as JSON, or `fallback` if there is none (or it can't be read). */
export function loadJsonPref<T>(key: string, fallback: T): T {
  const raw = loadPref(key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function saveJsonPref(key: string, value: unknown) {
  savePref(key, JSON.stringify(value));
}
