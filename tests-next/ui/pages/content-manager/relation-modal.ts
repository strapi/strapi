import type { Locator, Page } from '@playwright/test';

import { RelationField } from './relation-field';

/**
 * The relation modal of the Content Manager: an entry a relation field points to, opened on top
 * of the edit view (`Edit a relation`), or a new one (`Create a relation`). It has its own Save
 * and Publish buttons, and can open the entries its own relations point to (nested relations, with
 * a Back button).
 */
export class RelationModal {
  readonly root: Locator;

  /** Back to the previous entry of nested relations: disabled on the first one. */
  readonly backButton: Locator;

  readonly closeButton: Locator;

  /** Opens the entry in the full edit view. */
  readonly goToEntryButton: Locator;

  readonly saveButton: Locator;

  readonly publishButton: Locator;

  /** Opens the Blocks editor of the open entry in a modal of its own, on top of this one. */
  readonly expandButton: Locator;

  /** Closes the expanded Blocks editor (`expandButton`). */
  readonly collapseButton: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole('dialog').filter({ has: page.getByRole('banner') });
    this.backButton = this.root.getByRole('button', { name: 'Back', exact: true });
    this.closeButton = this.root.getByRole('button', { name: 'Close modal' });
    this.goToEntryButton = this.root.getByRole('button', { name: 'Go to entry' });
    this.saveButton = this.root.getByRole('button', { name: 'Save', exact: true });
    this.publishButton = this.root.getByRole('button', { name: 'Publish', exact: true });
    this.expandButton = this.root.getByRole('button', { name: 'Expand' });
    this.collapseButton = page.getByRole('button', { name: 'Collapse' });
  }

  /** The title of the modal, in its header: `Create a relation` or `Edit a relation`. */
  title(text: 'Create a relation' | 'Edit a relation'): Locator {
    return this.root.getByRole('banner').getByText(text, { exact: true });
  }

  /** The heading of the open entry: its title, `Untitled` for a new one. */
  heading(title: string): Locator {
    return this.root.getByRole('heading', { name: title });
  }

  /** A text field of the open entry, by its label. */
  textField(label: string): Locator {
    return this.root.getByRole('textbox', { name: label, exact: true });
  }

  /**
   * The status badge of the open entry, by its name in lower case: `draft`, `published`. The rows
   * of its relation fields have badges too, with no landmark between them and the entry's: the
   * entry's comes first, under its heading, above the fields.
   */
  status(name: 'draft' | 'published' | 'modified'): Locator {
    return this.root.getByRole('status', { name, exact: true }).first();
  }

  /** A text of the modal, or of the Blocks editor expanded on top of it. */
  text(text: string): Locator {
    return this.page.getByText(text);
  }

  /** A relation field of the open entry. */
  relationField(name: string): RelationField {
    return new RelationField(this.page, name, this.root);
  }

  /** An entry a relation of the open entry points to: opens it in the modal (nested relation). */
  relation(title: string): Locator {
    return this.root.getByRole('button', { name: title, exact: true });
  }

  /**
   * Confirms leaving the open entry with unsaved changes: the modal asks before it goes back,
   * closes, opens a nested relation or the full edit view.
   */
  async confirmDiscard() {
    await this.page.getByRole('button', { name: 'Confirm', exact: true }).click();
  }
}
