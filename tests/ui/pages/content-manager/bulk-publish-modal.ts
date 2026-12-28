import { expect, type Locator, type Page } from '@playwright/test';

import { DraftRelationsDialog } from './draft-relations-dialog';

/**
 * The `Publish entries` modal of the list view (`ListViewPage.bulkPublish`): the selected entries
 * and whether they can be published. Its Publish button opens the `Confirmation` dialog
 * (`DraftRelationsDialog`), which warns about relations to drafts.
 */
export class BulkPublishModal {
  readonly root: Locator;

  readonly heading: Locator;

  /** The Publish button of the footer: disabled while no entry is selected. */
  readonly publishButton: Locator;

  /** The checkbox of the modal's header row, for every listed entry. */
  readonly selectAll: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByLabel('Publish entries');
    this.heading = page.getByRole('heading', { name: 'Publish entries' });
    this.publishButton = this.root.getByRole('button', { name: 'Publish', exact: true });
    this.selectAll = this.root.getByRole('checkbox', { name: 'Select all entries' });
  }

  /** A count of the summary, by its label and number: `count('Ready to publish', 2)`. */
  count(label: string, value: number): Locator {
    return this.root.getByRole('gridcell', { name: `${label} ${value}`, exact: true });
  }

  /** The checkbox of a listed entry, by its title. */
  entryCheckbox(title: string): Locator {
    return this.root
      .getByRole('row')
      .filter({ has: this.page.getByRole('gridcell', { name: title, exact: true }) })
      .getByRole('checkbox');
  }

  /** The confirmation Publish asks for: `Are you sure you want to publish these entries?` */
  get confirmation(): Locator {
    return new DraftRelationsDialog(this.page).root;
  }

  /** Waits for the modal, after the Publish bulk action of the list. */
  async waitFor() {
    await expect(this.heading).toBeVisible();
  }

  /** Publish in the confirmation, once the modal's Publish button opened it. */
  async confirmPublish() {
    await new DraftRelationsDialog(this.page).publishButton.click();
    await expect(this.heading).toBeHidden();
  }

  /** Publishes the selected entries: Publish, then Publish in the confirmation. */
  async publish() {
    await this.publishButton.click();
    await this.confirmPublish();
  }
}
