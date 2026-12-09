import { expect, type Locator, type Page } from '@playwright/test';

/** Settings > Administration panel > Plugins: the plugins the app loads. */
export class PluginsPage {
  readonly heading: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Plugins', level: 1, exact: true });
  }

  async goto() {
    await this.page.goto('/admin/settings/list-plugins');
    await expect(this.heading).toBeVisible();
  }

  /** A plugin of the list, by its display name: `plugin('Bring your own AI key')`. */
  plugin(displayName: string): Locator {
    return this.page.getByRole('grid').getByText(displayName, { exact: true });
  }
}
