import { expect, type Locator, type Page } from '@playwright/test';

import { escapeRegExp } from './relation-field';

/**
 * The dialog that copies the components of another entry into a component field or a dynamic
 * zone (`Use existing content…`): pick an entry, then its components to copy.
 */
export class CopyComponentDialog {
  readonly root: Locator;

  constructor(page: Page, name?: string) {
    this.root = name ? page.getByRole('dialog', { name }) : page.getByRole('dialog');
  }

  /** Picks the entry to copy from, by its title, part of its button's name. */
  async pickEntry(title: string) {
    await this.root.getByRole('button', { name: new RegExp(escapeRegExp(title)) }).click();
  }

  /** A component of the picked entry, checked when it will be copied. */
  component(name: string): Locator {
    return this.root.getByRole('checkbox', { name });
  }

  /** Copies the checked components into the field and closes the dialog. */
  async useContent() {
    await this.root.getByRole('button', { name: 'Use content' }).click();
    await expect(this.root).toBeHidden();
  }
}
