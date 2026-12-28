import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Content Manager > an entry > Fill in from another locale (i18n): the dialog that copies another
 * locale's content into the open entry.
 */
export class FillFromLocaleDialog {
  readonly root: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    // An alertdialog titled `Confirmation` but not named after it: found by its Locale list.
    this.root = page
      .getByRole('alertdialog')
      .filter({ has: page.getByRole('combobox', { name: 'Locale', exact: true }) });
  }

  /** Opens the dialog from the header of the edit view, picks a locale and fills the form. */
  async fill(locale: string) {
    await this.page.getByRole('button', { name: 'Fill in from another locale' }).click();
    await this.root.getByRole('combobox', { name: 'Locale', exact: true }).click();
    await this.page.getByRole('option', { name: locale }).click();
    await this.root.getByRole('button', { name: 'Yes, fill in' }).click();
    await expect(this.root).toBeHidden();
  }
}
