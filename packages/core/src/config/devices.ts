// Device profiles: the workspace's devices (Playwright presets or custom
// viewports) as concrete emulation settings, and a device for any size.
import { androidDevice, androidViewport, type DeviceConfig, type ResolvedDevice } from '@pwt/shared';
import { devices as presets } from 'playwright';

/** Merges a device config with its Playwright preset (if any) into concrete emulation settings. */
export function resolveDevice(cfg: DeviceConfig): ResolvedDevice {
  if (cfg.android) {
    // An emulator: its screen as the page sees it (roughly; the device tells the real one).
    const android = androidDevice(cfg.id, cfg.android);
    const screen = androidViewport(android);
    return {
      id: cfg.id,
      name: cfg.name,
      category: cfg.category ?? (screen.tablet ? 'tablet' : 'phone'),
      viewport: { width: screen.width, height: screen.height },
      deviceScaleFactor: screen.scale,
      isMobile: true,
      hasTouch: true,
      android,
      source: cfg,
    };
  }
  const preset = cfg.preset ? presets[cfg.preset] : undefined;
  if (cfg.preset && !preset) throw new Error(`unknown Playwright device preset "${cfg.preset}"`);

  const viewport = cfg.viewport ?? preset!.viewport;
  const isMobile = cfg.isMobile ?? preset?.isMobile ?? false;
  const shortSide = Math.min(viewport.width, viewport.height);

  return {
    id: cfg.id,
    name: cfg.name,
    category: cfg.category ?? (isMobile ? (shortSide >= 600 ? 'tablet' : 'phone') : 'desktop'),
    viewport,
    deviceScaleFactor: cfg.deviceScaleFactor ?? preset?.deviceScaleFactor ?? 1,
    isMobile,
    hasTouch: cfg.hasTouch ?? preset?.hasTouch ?? false,
    userAgent: cfg.userAgent ?? preset?.userAgent,
    source: cfg,
  };
}

/** Used when the workspace has no devices.yaml. */
export const DEFAULT_DEVICES: DeviceConfig[] = [
  { id: 'desktop-1440', name: 'Desktop 1440', viewport: { width: 1440, height: 900 } },
  { id: 'iphone-15', name: 'iPhone 15', preset: 'iPhone 15' },
];

/** A device for a size: phones and tablets get mobile emulation with a matching user agent. */
export function deviceForSize(size: { width: number; height: number; type: 'phone' | 'tablet' | 'desktop'; name?: string }): ResolvedDevice {
  const mobile = size.type !== 'desktop';
  const ua = size.type === 'phone' ? presets['Pixel 7']?.userAgent : size.type === 'tablet' ? presets['Galaxy Tab S4']?.userAgent : undefined;
  return {
    id: `${size.width}x${size.height}`,
    name: `${size.name ? `${size.name} ` : ''}${size.width}×${size.height}`,
    category: size.type,
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.type === 'phone' ? 3 : size.type === 'tablet' ? 2 : 1,
    isMobile: mobile,
    hasTouch: mobile,
    ...(ua ? { userAgent: ua } : {}),
  };
}
