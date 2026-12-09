import type { Locator, Page } from '@playwright/test';

import { ListViewPage } from '../content-manager/list-view-page';

/** The Releases column (EE) the plugin adds to the Content Manager's list view. */
export class ReleasesColumn {
  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** The button of an entry's row, named after its count of releases: `1 release`. */
  button(rowText: string, label: string): Locator {
    return new ListViewPage(this.page).row(rowText).getByRole('button', { name: label });
  }

  /** A release of the list the button opens, by its name. */
  release(name: string): Locator {
    return this.page.getByRole('dialog').getByText(name, { exact: true });
  }
}
