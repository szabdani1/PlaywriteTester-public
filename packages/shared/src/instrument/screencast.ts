// A page's screen as a stream of JPEG frames (CDP screencast).
import type { Page } from 'playwright-core';

export interface Screencast {
  stop(): Promise<void>;
}

/**
 * Streams a page's screen as JPEG frames via Playwright's screencast API.
 * Frames arrive as events, so nothing extra shows up in traces. They are
 * capped at 2x the viewport: sharp on HiDPI without flooding sockets.
 */
export async function startScreencast(
  page: Page,
  viewport: { width: number; height: number; deviceScaleFactor?: number },
  onFrame: (jpeg: Buffer<ArrayBuffer>) => void,
): Promise<Screencast> {
  const scale = Math.min(viewport.deviceScaleFactor ?? 1, 2);
  await page.screencast.start({
    onFrame: ({ data }) => onFrame(Buffer.from(data)),
    size: { width: Math.round(viewport.width * scale), height: Math.round(viewport.height * scale) },
    quality: 80,
  });
  return {
    stop: () => page.screencast.stop().catch(() => {}),
  };
}
