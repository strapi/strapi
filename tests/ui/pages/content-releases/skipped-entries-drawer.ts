import { expect, type Locator, type Page } from '@playwright/test';

import { Notifications } from '../../components';

/**
 * The side panel that creates a release from the entries a released release skipped. Opened from
 * the release details page (`ReleaseDetailsPage.openSkippedEntriesDrawer`).
 */
export class SkippedEntriesDrawer {
  readonly root: Locator;

  readonly entries: Locator;

  readonly nameInput: Locator;

  readonly noScheduleCheckbox: Locator;

  readonly createButton: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole('dialog', { name: 'Create new release from skipped entries' });
    this.entries = this.root.getByRole('listitem');
    this.nameInput = this.root.getByRole('textbox', { name: 'Release name' });
    this.noScheduleCheckbox = this.root.getByRole('checkbox', {
      name: "I don't have a release date yet",
    });
    this.createButton = this.root.getByRole('button', { name: 'Create release' });
  }

  /** The "N entries carried over" heading. ICU plural copy, so whitespace is matched loosely. */
  carriedOverHeading(count: number): Locator {
    return this.root.getByRole('heading', {
      name: new RegExp(`^${count}\\s+entr(y|ies)\\s+carried over$`),
    });
  }

  entry(name: string): Locator {
    return this.entries.filter({ hasText: name });
  }

  async removeEntry(name: string) {
    await this.root.getByRole('button', { name: `Remove ${name}` }).click();
    await expect(this.entry(name)).toHaveCount(0);
  }

  releaseMode(label: string): Locator {
    return this.root.getByRole('radio', { name: label });
  }

  /** Submits, then waits for the success notification and the panel to close. */
  async createRelease() {
    await this.createButton.click();
    await new Notifications(this.page).dismiss('Release created');
    await expect(this.root).toBeHidden();
  }
}
