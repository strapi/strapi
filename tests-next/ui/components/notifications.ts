import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The notifications of the admin panel (`Saved document`, `Locale successfully added`…). They stay
 * until they time out, so two saves in a row show two: `dismiss` waits for one and closes it, as
 * a user does, so the next one is the only one with its text.
 */
export class Notifications {
  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** A notification, by its text. */
  get(text: string): Locator {
    return this.page.getByRole('status').filter({ hasText: text });
  }

  /** Waits for a notification and closes it. */
  async dismiss(text: string) {
    const item = this.page.getByRole('listitem').filter({ has: this.get(text) });
    await expect(item).toBeVisible();
    await item.getByRole('button', { name: 'Close' }).click();
    await expect(item).toBeHidden();
  }
}
