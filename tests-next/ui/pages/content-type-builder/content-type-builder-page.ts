import { expect, type Locator, type Page } from '@playwright/test';

import { Navigation } from '../../components';

/** The Content-Type Builder: its side menu of types and the view of one content type. */
export class ContentTypeBuilderPage {
  readonly saveButton: Locator;

  private readonly page: Page;

  private readonly menu: Locator;

  constructor(page: Page) {
    this.page = page;
    this.menu = page.getByRole('navigation', { name: 'Content-Type Builder' });
    this.saveButton = this.menu.getByRole('button', { name: 'Save', exact: true });
  }

  /** Opens the admin home, then the builder through the main navigation. */
  async open() {
    await this.page.goto('/admin');
    await new Navigation(this.page).mainLink('Content-Type Builder').click();
    await expect(this.menu.getByRole('heading', { name: 'Content-Type Builder' })).toBeVisible();
  }

  /** The link of a collection type in the side menu, by its display name. */
  collectionTypeLink(name: string) {
    return this.menu.getByRole('link', { name, exact: true });
  }

  /** Opens a content type from the side menu. */
  async openContentType(name: string) {
    await this.collectionTypeLink(name).click();
    await expect(this.page.getByRole('heading', { name, level: 1, exact: true })).toBeVisible();
  }

  /** A field row of the opened content type, by name and type (`title`, `Text`); not a component's inner field. */
  field(name: string, type: string) {
    return this.page
      .getByRole('button', { name, exact: true })
      .filter({ hasNot: this.page.getByRole('img') })
      .filter({ hasText: new RegExp(`${name}\\s*${type}`) });
  }
}
