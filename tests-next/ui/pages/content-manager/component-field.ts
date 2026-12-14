import type { Locator, Page } from '@playwright/test';

import { editViewField } from './media-field';

/**
 * A component field (single or repeatable) of the edit view. On a collection type its add
 * buttons open a menu: an empty entry, or a copy of another entry's (`Use existing content…`).
 */
export class ComponentField {
  /** The field, while it has no entry: the innermost one when components are nested. */
  readonly empty: Locator;

  private readonly page: Page;

  private readonly label: string;

  constructor(page: Page, label: string) {
    this.page = page;
    this.label = label;
    this.empty = editViewField(page, label, this.emptyButtonIn(page));
  }

  /** The placeholder of a field with no entry: `No entry yet. Click to add one.` */
  get emptyButton(): Locator {
    return this.emptyButtonIn(this.empty);
  }

  /** Adds an empty entry to the field while it has none. */
  async addEmptyEntry() {
    await this.emptyButton.click();
    await this.emptyEntryMenuItem.click();
  }

  /** Opens the copy dialog (`Use existing content…`) of the field while it has no entry. */
  async useExistingContent() {
    await this.emptyButton.click();
    await this.page.getByRole('menuitem', { name: 'Use existing content…' }).click();
  }

  /**
   * Adds an empty entry to a repeatable component that has some, from its `Add an entry` button
   * (only one repeatable component of the form may have entries).
   */
  async addAnotherEmptyEntry() {
    await this.page.getByRole('button', { name: 'Add an entry', exact: true }).click();
    await this.emptyEntryMenuItem.click();
  }

  /** The field, once it has entries: it holds their `Add an entry` button. */
  private get withEntries(): Locator {
    return editViewField(
      this.page,
      this.label,
      this.page.getByRole('button', { name: 'Add an entry', exact: true })
    );
  }

  private get emptyEntryMenuItem(): Locator {
    return this.page.getByRole('menuitem', { name: 'Empty entry' });
  }

  private emptyButtonIn(scope: Page | Locator): Locator {
    return scope.getByRole('button', { name: 'No entry yet. Click to add one.' });
  }

  /**
   * The expanded entries of a repeatable component that has some: their fields are in the form.
   * Adding an entry expands it and collapses the others, not in the same render.
   */
  get expandedEntries(): Locator {
    return this.withEntries.getByRole('region');
  }

  /** A text field of the expanded entry of a repeatable component, by its label. */
  expandedEntryTextField(label: string): Locator {
    return this.expandedEntries.getByRole('textbox', { name: label, exact: true });
  }

  /**
   * Deletes the expanded entry of a repeatable component that has some. An entry's header is a
   * heading holding its toggle and its actions. Its toggle is named after the component's main
   * field, the same for every entry of a component with no text field (`unique.top-level`), so
   * the entry is the one whose toggle is expanded.
   */
  async deleteExpandedEntry() {
    await this.withEntries
      .getByRole('heading')
      .filter({ has: this.page.getByRole('button', { expanded: true }) })
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
  }
}
