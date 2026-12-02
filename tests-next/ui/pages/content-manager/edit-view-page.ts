import { URL } from 'node:url';

import { expect, type Locator, type Page } from '@playwright/test';

/** Content Manager > an entry: the edit view. */
export class EditViewPage {
  /** The Publish button of the Entry panel. */
  readonly publishButton: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.publishButton = page.getByRole('button', { name: 'Publish', exact: true });
  }

  /** A text field of the entry, by its label (the attribute name by default). */
  textField(label: string): Locator {
    return this.page.getByRole('textbox', { name: label });
  }

  /** A notification, such as `Saved document` after a save. */
  notification(text: string): Locator {
    return this.page.getByRole('status').filter({ hasText: text });
  }

  /** Saves the entry. A new entry's URL then ends with its documentId. */
  async save() {
    await this.page.getByRole('button', { name: 'Save', exact: true }).click();
  }

  /** Goes back to the list view, with the Back link of the header. */
  async back() {
    await this.page.getByRole('link', { name: 'Back' }).click();
  }

  /** The entry's title: the value of its main field. */
  heading(title: string) {
    return this.page.getByRole('heading', { name: title, level: 1 });
  }

  /** Waits for the edit view of an entry, by its title (`Create an entry` for a new one). */
  async waitFor(title: string) {
    await expect(this.heading(title)).toBeVisible();
  }

  /** The documentId of the open entry, from the URL. */
  documentId() {
    const id = new URL(this.page.url()).pathname.split('/').pop();
    if (!id) {
      throw new Error(`No documentId in ${this.page.url()}`);
    }
    return id;
  }
}
