import { expect, type Locator, type Page } from '@playwright/test';

import { Navigation } from '../../components/navigation';

/** Content Manager > a collection type: the list of its entries. */
export class ListViewPage {
  /** The rows of the list, its header row included. */
  readonly rows: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.rows = page.getByRole('grid').getByRole('row');
  }

  /** The title of the list: the content type's display name. */
  heading(displayName: string): Locator {
    return this.page.getByRole('heading', { name: displayName, level: 1, exact: true });
  }

  /** By uid and display name: `goto('api::article.article', 'Article')`. */
  async goto(uid: string, displayName: string) {
    await this.page.goto(`/admin/content-manager/collection-types/${uid}`);
    await expect(this.heading(displayName)).toBeVisible();
  }

  /** Through the main navigation and the Content Manager menu: `open('Products')`. */
  async open(displayName: string) {
    await new Navigation(this.page).openContentManager(displayName);
    await expect(this.heading(displayName)).toBeVisible();
  }

  /** Opens the create view of an entry (EditViewPage). */
  async createEntry() {
    // The list shows this link twice when it has no entry: in its header and in the empty state.
    await this.page.getByRole('link', { name: 'Create new entry' }).first().click();
  }

  /** Searches the list for a term, from the Search button of its toolbar. */
  async search(displayName: string, term: string) {
    await this.page.getByRole('button', { name: 'Search', exact: true }).click();
    const searchbox = this.page.getByRole('searchbox', { name: `Search for ${displayName}` });
    await searchbox.fill(term);
    await searchbox.press('Enter');
  }

  /** A row of the list, by the text of one of its cells. */
  row(cellText: string): Locator {
    return this.rows.filter({
      has: this.page.getByRole('gridcell', { name: cellText, exact: true }),
    });
  }

  /** Opens an entry's edit view (EditViewPage) by clicking a cell of its row. */
  async openEntry(cellText: string) {
    await this.page.getByRole('gridcell', { name: cellText, exact: true }).click();
  }
}
