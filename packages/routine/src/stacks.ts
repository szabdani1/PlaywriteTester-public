// Where Playwright says an action came from. It points each action at the first
// stack frame outside its own code; keyboard and touch runs perform the actions
// from their own files, so those are hidden too and the routine's line shows.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Hides Playwright and `fileUrl` (the caller's import.meta.url) from action locations. */
export function hideFromStacks(fileUrl: string) {
  try {
    const require = createRequire(fileUrl);
    const { utils } = require('playwright-core/lib/coreBundle') as { utils?: { setBoxedStackPrefixes?: (p: string[]) => void } };
    utils?.setBoxedStackPrefixes?.([path.dirname(require.resolve('playwright/package.json')), fileURLToPath(fileUrl), new URL(fileUrl).href]);
  } catch {
    /* only the reported locations suffer */
  }
}
