import type { Locator, Page } from '@playwright/test';

/**
 * The dialog the list view's `Duplicate` row action opens when an entry can't be duplicated
 * directly (a unique field): it lists the fields to change, and its `Create` link opens a
 * pre-filled create view.
 */
export class DuplicateDialog {
  readonly root: Locator;

  readonly heading: Locator;

  readonly cancelButton: Locator;

  /** The `Create` link, to the pre-filled create view. */
  readonly createLink: Locator;

  constructor(page: Page) {
    this.root = page.getByRole('dialog', { name: 'Duplicate' });
    this.heading = this.root.getByRole('heading', { name: 'Duplicate' });
    this.cancelButton = this.root.getByRole('button', { name: 'Cancel' });
    this.createLink = this.root.getByRole('link', { name: 'Create', exact: true });
  }

  /** A text of the dialog: its message, or a field to change (`slug`). */
  text(text: string | RegExp): Locator {
    return this.root.getByText(text);
  }
}
