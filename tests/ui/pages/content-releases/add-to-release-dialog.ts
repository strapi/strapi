import { expect, type Locator, type Page } from '@playwright/test';

import { Notifications } from '../../components';

/**
 * The "Add to release" dialog of the Content Manager (EE): opened from an entry's edit view
 * (`openFromEditView`), a row of the list view (`openFromListRow`), or the bulk actions of the
 * list view (`openFromBulkActions`).
 */
export class AddToReleaseDialog {
  readonly root: Locator;

  readonly releaseSelect: Locator;

  readonly continueButton: Locator;

  /** The `Add to release` bulk action of the list view, shown once entries are selected. */
  readonly bulkActionButton: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole('dialog', { name: 'Add to release' });
    this.releaseSelect = page.getByRole('combobox', { name: 'Select a release' });
    this.continueButton = page.getByRole('button', { name: 'Continue' });
    this.bulkActionButton = page.getByRole('button', { name: /add to release/i });
  }

  /** From the edit view's Entry panel menu. */
  async openFromEditView() {
    await this.page.getByRole('button', { name: 'More document actions' }).click();
    await this.page.getByRole('menuitem', { name: 'Add to release' }).click();
    await expect(this.root).toBeVisible();
  }

  /** From the actions menu of a list view row, by a cell of the row. */
  async openFromListRow(cellText: string) {
    await this.page
      .getByRole('row')
      .filter({ has: this.page.getByRole('gridcell', { name: cellText, exact: true }) })
      .getByRole('button', { name: 'Row actions' })
      .click();
    await this.page.getByRole('menuitem', { name: 'Add to release' }).click();
    await expect(this.releaseSelect).toBeVisible();
  }

  /** From the bulk actions of the list view, once entries are selected. */
  async openFromBulkActions() {
    await this.bulkActionButton.click();
    await expect(this.releaseSelect).toBeVisible();
  }

  /** The Publish / Unpublish choice of the edit view's dialog. */
  action(name: 'Publish' | 'Unpublish'): Locator {
    return this.root.getByRole('radio', { name, exact: true });
  }

  async selectRelease(name: string) {
    await this.releaseSelect.click();
    await this.page.getByRole('option', { name }).click();
  }

  /**
   * Picks the action of the bulk dialog. The list's own bulk actions, behind the dialog, are
   * labelled the same: the options are the dialog's radio group.
   */
  async selectBulkAction(action: 'publish' | 'unpublish') {
    await this.page
      .getByRole('radiogroup', { name: 'action' })
      .getByText(action === 'publish' ? 'Publish' : 'Unpublish', { exact: true })
      .click();
  }

  /** Adds the entry, and waits for the `Entry added to release` notification and closes it. */
  async addEntry() {
    await this.continueButton.click();
    await new Notifications(this.page).dismiss('Entry added to release');
  }

  /** Adds the selected entries (bulk), and waits for the success notification. */
  async addEntries() {
    await this.page.getByText('continue').click();
    await expect(new Notifications(this.page).get(/Successfully added to release./)).toBeVisible();
  }
}
