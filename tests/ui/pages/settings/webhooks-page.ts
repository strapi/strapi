import { expect, type Locator, type Page } from '@playwright/test';

import { Navigation } from '../../components';

/** Settings > Global Settings > Webhooks: the list of webhooks, and the form of a new one. */
export class WebhooksPage {
  readonly heading: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Webhooks', level: 1 });
  }

  /** Through the main navigation and the Settings menu. */
  async open() {
    await new Navigation(this.page).openSettings('Global Settings', 'Webhooks');
    await expect(this.heading).toBeVisible();
  }

  /**
   * Creates a webhook from the list: `Create new webhook` (shown twice on an empty list, in the
   * header and the empty state), its name and URL, then Save. Waits for the saved webhook's page,
   * whose URL ends with its id.
   */
  async create({ name, url }: { name: string; url: string }) {
    await this.page.getByRole('link', { name: 'Create new webhook' }).first().click();
    await expect(
      this.page.getByRole('heading', { name: 'Create a webhook', level: 1 })
    ).toBeVisible();
    await this.page.getByRole('textbox', { name: 'Name' }).fill(name);
    await this.page.getByRole('textbox', { name: 'Url' }).fill(url);
    await this.page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(this.page).toHaveURL(/\/admin\/settings\/webhooks\/(?!create)[^/]+$/);
  }
}
