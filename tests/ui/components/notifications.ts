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

  /**
   * The region the notifications render in. Other live regions use the `status` role too, such as
   * the Media Library's drag-and-drop announcements.
   */
  private get region(): Locator {
    return this.page.getByRole('region', { name: 'Notifications' });
  }

  /** A notification, by its text. */
  get(text: string | RegExp): Locator {
    return this.region.getByRole('status').filter({ hasText: text });
  }

  /** An error notification (`role="alert"`), by its text: a failed publish. */
  error(text: string | RegExp): Locator {
    return this.region.getByRole('alert').filter({ hasText: text });
  }

  /** Waits for a notification and closes it. */
  async dismiss(text: string) {
    await this.close(this.page.getByRole('status').filter({ hasText: text }));
  }

  /** Waits for an error notification and closes it. */
  async dismissError(text: string | RegExp) {
    await this.close(this.page.getByRole('alert').filter({ hasText: text }));
  }

  private async close(notification: Locator) {
    const item = this.region.getByRole('listitem').filter({ has: notification });
    await expect(item).toBeVisible();
    await item.getByRole('button', { name: 'Close' }).click();
    await expect(item).toBeHidden();
  }
}
