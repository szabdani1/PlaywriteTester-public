// How a page looks to someone with low vision, or with accessibility settings
// on: a simulated vision deficiency (Chromium's rendering emulation: blur, low
// contrast, color blindness), a larger default text size, forced colors (high
// contrast), more contrast, reduced motion.
import type { Page } from 'playwright-core';
import type { VisionSettings } from '../a11y.ts';
import { internalCdp } from './cdp.ts';

/** Chromium's default font sizes (standard, monospace), scaled like the browser's text size setting. */
const STANDARD_PX = 16;
const FIXED_PX = 13;

export async function applyVision(page: Page, v: VisionSettings): Promise<void> {
  await internalCdp(page, async (cdp) => {
    await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: v.deficiency });
    await cdp.send('Page.setFontSizes', { fontSizes: { standard: Math.round(STANDARD_PX * v.textScale), fixed: Math.round(FIXED_PX * v.textScale) } });
  });
  await page.emulateMedia({
    forcedColors: v.forcedColors ? 'active' : 'none',
    contrast: v.moreContrast ? 'more' : 'no-preference',
    reducedMotion: v.reducedMotion ? 'reduce' : 'no-preference',
  });
}
