import { expect, type Locator, type Page } from '@playwright/test';

import { Notifications } from '../../components';

/**
 * Content Manager > an entry > Content history (EE, `cms-content-history`): the versions of the
 * entry, latest first, and the form of the selected one, read-only.
 */
export class HistoryPage {
  /** The cards of the versions list, latest first. */
  readonly versions: Locator;

  /** The `Restore` button of the header, for the selected version. */
  readonly restoreButton: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.versions = page.getByRole('listitem', { name: 'Version card' });
    this.restoreButton = page.getByRole('button', { name: 'Restore', exact: true });
  }

  /**
   * Opens the history of the open entry, from the `Content history` item of the edit view's
   * header menu, and waits for its URL. The menu button stays disabled while the entry loads.
   */
  async open() {
    const moreActions = this.page.getByRole('button', { name: 'More actions', exact: true });
    await expect(moreActions).toBeEnabled();
    await moreActions.click();
    await this.page.getByRole('menuitem', { name: 'Content history' }).click();
    await expect(this.page).toHaveURL(/\/history(\?.*)?$/);
  }

  /**
   * A version card by its place in the list: 0 is the latest (the current version). The list is
   * ordered by date, and the place is what the tests check.
   */
  version(index: number): Locator {
    return this.versions.nth(index);
  }

  /** A text of a version card: `(current)`, or its status `Draft`, `Published`, `Modified`. */
  versionText(index: number, text: string): Locator {
    return this.version(index).getByText(text);
  }

  /**
   * Restores the selected version, through the confirmation dialog. Strapi then goes back to the
   * edit view: waits for the `Version restored.` notification and closes it.
   */
  async restore() {
    await this.restoreButton.click();
    const dialog = this.page.getByRole('alertdialog', { name: 'Confirmation' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(dialog).toBeHidden();
    await new Notifications(this.page).dismiss('Version restored.');
    await expect(this.page).not.toHaveURL(/\/history(\?.*)?$/);
  }

  /** Goes back to the edit view of the entry, with the Back link of the header. */
  async back() {
    await this.page.getByRole('link', { name: 'Back' }).click();
    await expect(this.page).not.toHaveURL(/\/history(\?.*)?$/);
  }

  /** The alert of a version whose relations point to entries deleted since. */
  get missingRelationAlert(): Locator {
    return this.page.getByText(/missing relation/i);
  }

  /** A related entry the version shows, as a link to it: `relationLink('Coach Beard')`. */
  relationLink(name: string): Locator {
    return this.page.getByRole('link', { name, exact: true });
  }

  /** A text of the page: a value the selected version shows, or the name of a related entry. */
  text(text: string): Locator {
    return this.page.getByText(text);
  }
}
