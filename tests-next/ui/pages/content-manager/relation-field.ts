import type { Locator, Page } from '@playwright/test';

/** `text` as a regular expression source that matches it literally. */
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A relation field of the Content Manager, by its attribute name: its combobox, the options of
 * the open combobox and the entries it points to.
 *
 * `scope` is where the field is: the edit view (the page, by default), a relation modal
 * (`RelationModal.relationField`) or one component of a dynamic zone, when two components have a
 * field of that name. The options are in a popover outside of it, so they are looked up in the
 * whole page.
 */
export class RelationField {
  /**
   * The combobox of the field. Its name gets the count of relations after the first one
   * (`oneToMany (1)`), and is matched exactly: `manyToMany` is not `manyToManyBi`.
   */
  readonly combobox: Locator;

  /** The `Create a relation` option of the open combobox: creates the entry in a modal. */
  readonly createRelationOption: Locator;

  private readonly page: Page;

  private readonly scope: Page | Locator;

  constructor(page: Page, name: string, scope: Page | Locator = page) {
    this.page = page;
    this.scope = scope;
    this.combobox = scope.getByRole('combobox', {
      name: new RegExp(`^${escapeRegExp(name)}( \\(\\d+\\))?$`),
    });
    this.createRelationOption = page.getByRole('option', { name: 'Create a relation' });
  }

  /** Opens the combobox: its options list the entries the field can point to. */
  async open() {
    await this.combobox.click();
  }

  /**
   * An option of the open combobox, by the entry's title, and its status when given. An option
   * is the title and a status badge (`role="status"`, named `draft` or `published`), so its
   * accessible name is not simply `<title><status>`.
   */
  option(title: string, status?: 'draft' | 'published' | 'modified'): Locator {
    const option = this.page
      .getByRole('option')
      .filter({ has: this.page.getByText(title, { exact: true }) });
    return status
      ? option.filter({ has: this.page.getByRole('status', { name: status }) })
      : option;
  }

  optionContent(title: string) {
    const option = this.option(title);
    return {
      label: option.getByText(title, { exact: true }),
      icon: option.getByRole('img'),
      status: option.getByRole('status'),
    };
  }

  /** Points the field to an existing entry: opens the combobox and picks its option. */
  async connect(title: string, status?: 'draft' | 'published' | 'modified') {
    await this.open();
    await this.option(title, status).click();
  }

  /** Opens the combobox and picks `Create a relation`: the relation modal opens. */
  async createRelation() {
    await this.open();
    await this.createRelationOption.click();
  }

  /** An entry the field points to, by its title: a button that opens it in a relation modal. */
  relation(title: string): Locator {
    return this.scope.getByRole('button', { name: title, exact: true });
  }

  /**
   * The row of an entry the field points to: its title, status, Drag and Remove buttons. The
   * innermost list item: a dynamic zone item around the field holds it too.
   */
  relationItem(title: string): Locator {
    return this.relationItems.filter({
      has: this.page.getByRole('button', { name: title, exact: true }),
    });
  }

  /** The status badge of an entry the field points to: `relationStatus('Led Tasso', 'draft')`. */
  relationStatus(title: string, status: 'draft' | 'published' | 'modified'): Locator {
    return this.relationItem(title).getByRole('status', { name: status });
  }

  /**
   * The rows of the entries the field points to, in their order: the list items with a Remove
   * button and no list inside (a dynamic zone item around the field holds them).
   */
  get relationItems(): Locator {
    return this.scope
      .getByRole('listitem')
      .filter({ has: this.page.getByRole('button', { name: 'Remove' }) })
      .filter({ hasNot: this.page.getByRole('listitem') });
  }

  /** Removes an entry from the field, with the Remove button of its row. */
  async remove(title: string) {
    await this.relationItem(title).getByRole('button', { name: 'Remove' }).click();
  }

  /** Moves an entry one row up, from the keyboard, with the Drag button of its row. */
  async moveUp(title: string) {
    await this.relationItem(title).getByRole('button', { name: 'Drag' }).focus();
    await this.page.keyboard.press('Space');
    await this.page.keyboard.press('ArrowUp');
    await this.page.keyboard.press('Space');
  }
}
