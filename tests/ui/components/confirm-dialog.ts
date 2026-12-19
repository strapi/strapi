import { expect, type Locator, type Page } from '@playwright/test';

/** The `Confirmation` dialog: delete actions, unpublishing a modified entry… */
export class ConfirmDialog {
  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  get root() {
    return this.page.getByRole('alertdialog', { name: 'Confirmation' });
  }

  /** The Confirm button: disabled, with a spinner, while the action it confirms is pending. */
  get confirmButton(): Locator {
    return this.root.getByRole('button', { name: 'Confirm' });
  }

  /** A choice of the dialog: `option('Unpublish and keep last draft')`. */
  option(name: string): Locator {
    return this.root.getByRole('radio', { name, exact: true });
  }

  async confirm() {
    await this.confirmButton.click();
    await expect(this.root).toBeHidden();
  }

  async cancel() {
    await this.root.getByRole('button', { name: 'Cancel' }).click();
    await expect(this.root).toBeHidden();
  }
}
