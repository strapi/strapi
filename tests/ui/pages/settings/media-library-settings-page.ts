import { expect, type Locator, type Page } from '@playwright/test';

/** Settings > Global Settings > Media Library: the settings of the uploads. */
export class MediaLibrarySettingsPage {
  readonly heading: Locator;

  /** The title of the AI captions and alternative texts section (Strapi AI). */
  readonly aiMetadataHeading: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Media Library', level: 1, exact: true });
    this.aiMetadataHeading = page.getByRole('heading', {
      name: 'Generate AI captions and alt texts automatically on upload!',
    });
  }

  async goto() {
    await this.page.goto('/admin/settings/media-library');
    await expect(this.heading).toBeVisible();
  }
}
