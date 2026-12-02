import type { Locator, Page } from '@playwright/test';

/**
 * The `Publish entries` modal of the list view (`ListViewPage.bulkPublish`): the selected entries
 * and whether they can be published. Its Publish button opens the `Confirmation` dialog
 * (`DraftRelationsDialog`), which warns about relations to drafts.
 */
export class BulkPublishModal {
  readonly root: Locator;

  readonly heading: Locator;

  readonly publishButton: Locator;

  constructor(page: Page) {
    this.root = page.getByLabel('Publish entries');
    this.heading = page.getByRole('heading', { name: 'Publish entries' });
    this.publishButton = this.root.getByRole('button', { name: 'Publish', exact: true });
  }
}
