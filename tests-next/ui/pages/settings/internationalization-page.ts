import { expect, type Locator, type Page } from '@playwright/test';

import { ConfirmDialog, Navigation } from '../../components';

/** Settings > Global Settings > Internationalization: the locales of the app (i18n). */
export class InternationalizationPage {
  readonly heading: Locator;

  /** The rows of the locales grid, its header row included. */
  readonly rows: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Internationalization', level: 1 });
    this.rows = page.getByRole('grid').getByRole('row');
  }

  async goto() {
    await this.page.goto('/admin/settings/internationalization');
    await expect(this.heading).toBeVisible();
  }

  /** Through the main navigation and the Settings menu. */
  async open() {
    await new Navigation(this.page).openSettings('Global Settings', 'Internationalization');
    await expect(this.heading).toBeVisible();
  }

  /** The cell of a locale, by its display name: `cell('French (fr)')`. */
  cell(name: string): Locator {
    return this.page.getByRole('grid').getByRole('gridcell', { name, exact: true });
  }

  /** A notification, such as `Locale successfully added`. */
  notification(text: string): Locator {
    return this.page.getByRole('status').filter({ hasText: text });
  }

  /** The Add new locale dialog. */
  get addDialog(): Locator {
    return this.page.getByRole('dialog', { name: 'Add new locale' });
  }

  /**
   * Adds a locale from the Add new locale dialog, by its option in the Locales list:
   * `addLocale('I', 'Italian (it)')` types `I` to scroll the list to it.
   */
  async addLocale(typeahead: string, option: string) {
    await this.page.getByRole('button', { name: 'Add new locale' }).click();
    await expect(this.addDialog).toBeVisible();
    await expect(this.addDialog.getByRole('heading', { name: 'Configuration' })).toBeVisible();
    await this.addDialog.getByRole('combobox', { name: 'Locales' }).click();
    await this.page.keyboard.press(typeahead);
    await this.page.getByRole('option', { name: option }).click();
    const save = this.addDialog.getByRole('button', { name: 'Save' });
    await expect(save).toBeEnabled();
    await save.click();
  }

  /** Deletes a locale, from the Delete button of its row. */
  async deleteLocale(name: string) {
    await this.page.getByRole('button', { name: `Delete ${name} locale` }).click();
    await new ConfirmDialog(this.page).confirm();
  }

  /** Opens the edit dialog of a locale and gives it another display name. */
  async rename(name: string, displayName: string) {
    await this.cell(name).click();
    await this.page.getByRole('textbox', { name: 'Locale display name' }).fill(displayName);
    await this.page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  }
}
