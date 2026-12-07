import { test as base, expect } from '../../../fixtures';
import { ReleasesPage } from './page-objects/ReleasesPage';

/**
 * The releases list page object, for the specs that run their own setup.
 */
export const testWithPageObjects = base.extend<{ releases: ReleasesPage }>({
  releases: async ({ page }, use) => {
    await use(new ReleasesPage(page));
  },
});

export { expect };
