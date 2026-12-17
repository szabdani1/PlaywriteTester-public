// Android emulators as sizes (docs/plans/android-emulators.md), the pure
// parts: device profiles, Android versions and their emulator images, and the
// settings a device can have (font size, dark mode, landscape).
import type { AndroidDeviceConfig } from './config.ts';

/** Emulator hardware profiles (avdmanager's -d): their screens in pixels and density (dpi). */
export const ANDROID_PROFILES: Record<string, { name: string; width: number; height: number; density: number; tablet?: boolean }> = {
  pixel_8: { name: 'Pixel 8', width: 1080, height: 2400, density: 420 },
  pixel_7: { name: 'Pixel 7', width: 1080, height: 2400, density: 420 },
  small_phone: { name: 'Small phone', width: 720, height: 1280, density: 320 },
  medium_phone: { name: 'Medium phone', width: 1080, height: 2400, density: 420 },
  pixel_tablet: { name: 'Pixel Tablet', width: 2560, height: 1600, density: 320, tablet: true },
  medium_tablet: { name: 'Medium tablet', width: 2560, height: 1600, density: 320, tablet: true },
};

/** Android's text sizes (Settings → Display → Font size), as tester words. */
export const FONT_SCALES = { 1: 'Default text', 1.15: 'Large text', 1.3: 'Larger text', 1.5: 'Largest text' } as const;

/** Density-independent pixels (dp) of `px` at `density` dpi: on Android Chrome, CSS pixels are dp. */
export const dp = (px: number, density: number) => Math.round((px * 160) / density);

// ── Android versions ─────────────────────────────────────────────────────

/** The version a device runs when devices.yaml doesn't say. */
const DEFAULT_ANDROID_VERSION = 15;

/** Android versions and their API levels; later ones are version + 20. */
const API_LEVELS: Record<number, number> = { 9: 28, 10: 29, 11: 30, 12: 31, 13: 33, 14: 34, 15: 35, 16: 36 };

const apiLevel = (version: number) => API_LEVELS[version] ?? version + 20;

/** The Android version of an API level (12L, API 32, has none of its own). */
export function androidVersion(api: number): number | undefined {
  const known = Object.entries(API_LEVELS).find(([, a]) => a === api);
  if (known) return Number(known[0]);
  return api >= 33 ? api - 20 : undefined;
}

export interface AndroidImage {
  version: number;
  api: number;
  /** The SDK package, e.g. system-images;android-35;google_apis_playstore;x86_64. */
  package: string;
  /** Its download. */
  bytes: number;
}

/**
 * Google's emulator images with Google Play (Chrome included) for one
 * processor type (x86_64, arm64-v8a), one per Android version: its release
 * image, not previews, betas or extension updates. Newest first.
 */
export function parseImageCatalog(xml: string, abi: string): AndroidImage[] {
  const out = new Map<number, AndroidImage>();
  for (const [, pkg = '', body = ''] of xml.matchAll(/<remotePackage path="([^"]+)"[^>]*>([\s\S]*?)<\/remotePackage>/g)) {
    const m = /^system-images;android-(\d+)(?:\.0)?;google_apis_playstore;([\w-]+)$/.exec(pkg);
    if (!m || m[2] !== abi || /<channelRef ref="channel-[1-9]"/.test(body)) continue;
    const api = Number(m[1]);
    const version = androidVersion(api);
    if (version === undefined || out.has(version)) continue;
    out.set(version, { version, api, package: pkg, bytes: Number(/<size>(\d+)<\/size>/.exec(body)?.[1] ?? 0) });
  }
  return [...out.values()].sort((a, b) => b.version - a.version);
}

// ── a device ─────────────────────────────────────────────────────────────

/** An Android device as runs and the emulators use it: its profile's screen, its version, its settings. */
export interface AndroidDevice {
  profile: string;
  version: number;
  api: number;
  /** The emulator's name. */
  avd: string;
  fontScale: number;
  dark: boolean;
  landscape: boolean;
}

export function androidDevice(id: string, a: AndroidDeviceConfig): AndroidDevice {
  const version = a.version ?? DEFAULT_ANDROID_VERSION;
  return { profile: a.profile, version, api: apiLevel(version), avd: `pwt-${id}`, fontScale: a.fontScale, dark: a.dark, landscape: a.landscape };
}

/** "Android 15 · Larger text · dark · landscape": what's special about it, in words. */
export function androidLabel(a: Pick<AndroidDevice, 'version' | 'fontScale' | 'dark' | 'landscape'>): string {
  return [`Android ${a.version}`, a.fontScale !== 1 ? (FONT_SCALES[a.fontScale as keyof typeof FONT_SCALES] ?? `text ×${a.fontScale}`) : '', a.dark ? 'dark' : '', a.landscape ? 'landscape' : '']
    .filter(Boolean)
    .join(' · ');
}

/** Its screen in CSS pixels (dp), as the page sees it with Chrome's bars (roughly: the real size comes from the device). */
export function androidViewport(a: Pick<AndroidDevice, 'profile' | 'landscape'>): { width: number; height: number; scale: number; tablet: boolean } {
  const p = ANDROID_PROFILES[a.profile] ?? ANDROID_PROFILES.pixel_8!;
  const w = dp(p.width, p.density);
  const h = dp(p.height, p.density);
  return { width: a.landscape ? h : w, height: a.landscape ? w : h, scale: p.density / 160, tablet: !!p.tablet };
}
