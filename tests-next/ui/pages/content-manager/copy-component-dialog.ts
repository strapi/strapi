import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The dialog that copies the components of another entry into a component field or a dynamic
 * zone (`Use existing content…`): pick an entry, then its components to copy. Named after the
 * field (`Copy existing variations`, `Copy an existing component_single` for a single component),
 * or in a dynamic zone after the component (`Copy existing component`).
 */
export class CopyComponentDialog {
  readonly root: Locator;

  constructor(page: Page, name: string) {
    this.root = page.getByRole('dialog', { name });
  }

  /** Picks the entry to copy from, by its title, part of its button's name. */
  async pickEntry(title: string) {
    await this.root.getByRole('button', { name: title }).click();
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
