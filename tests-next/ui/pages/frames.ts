import type { Page } from '@playwright/test';

/**
 * Resolves once the page painted two frames, so React committed what it had to render after the
 * last change. For a check that something is absent, when nothing visible tells that the render
 * is over. A string, since it runs in the page and the suite's tsconfig has no DOM types.
 */
export const twoFrames = (page: Page): Promise<unknown> =>
  page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
