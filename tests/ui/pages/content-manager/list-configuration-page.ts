import { expect, type Locator, type Page } from '@playwright/test';

/** Content Manager > a collection type > Configure the view: the settings of its list view. */
export class ListConfigurationPage {
  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** The title of the page: `Configure the view — Article`. */
  heading(displayName: string): Locator {
    return this.page.getByRole('heading', {
      name: `Configure the view — ${displayName}`,
      level: 1,
    });
  }

  /** Waits for the page of a content type, by its display name. */
  async waitFor(displayName: string) {
    await expect(this.heading(displayName)).toBeVisible();
  }

  /** A switch of the Settings section: `Enable search`, `Enable bulk actions`… */
  setting(label: string): Locator {
    return this.page.getByRole('checkbox', { name: label, exact: true });
  }

  /** Saves the configuration. */
  async save() {
    await this.page.getByRole('button', { name: 'Save', exact: true }).click();
  }

  /** Goes back to the list view (ListViewPage), with the Back link of the header. */
  async back() {
    await this.page.getByRole('link', { name: 'Back' }).click();
  }
}
