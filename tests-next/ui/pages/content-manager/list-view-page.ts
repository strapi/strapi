import { expect, type Locator, type Page } from '@playwright/test';

import { Navigation } from '../../components/navigation';
import { twoFrames } from '../frames';

/** Content Manager > a collection type: the list of its entries. */
export class ListViewPage {
  /** The rows of the list, its header row included. Not the grids of dialogs (bulk publish). */
  readonly rows: Locator;

  /** The locale switcher of a localized content type (i18n), in the header. */
  readonly locales: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.rows = page.getByRole('main').getByRole('grid').getByRole('row');
    this.locales = page.getByRole('combobox', { name: 'Select a locale' });
  }

  /** An option of the open locale switcher: `localeOption('Spanish (es)')`. */
  localeOption(name: string): Locator {
    return this.page.getByRole('option', { name });
  }

  /** Shows the entries of another locale, from the locale switcher of the header. */
  async selectLocale(name: string) {
    await this.locales.click();
    await this.localeOption(name).click();
    await expect(this.locales).toHaveText(name);
  }

  /**
   * A cell of the list, by its exact text. The header row has cells too: `cell('Available in')`
   * is the column the i18n plugin adds.
   */
  cell(text: string): Locator {
    return this.page
      .getByRole('main')
      .getByRole('grid')
      .getByRole('gridcell', { name: text, exact: true });
  }

  /** A cell of an entry's row: `rowCell('T-shirt', 'English (en) (default)')`. */
  rowCell(rowText: string, text: string): Locator {
    return this.row(rowText).getByRole('gridcell', { name: text, exact: true });
  }

  /**
   * The button of the `Available in` cell of an entry's row (i18n), named after the entry's
   * locales: it opens the list of the others.
   */
  availableInButton(rowText: string, locales: string): Locator {
    return this.row(rowText).getByRole('button', { name: locales, exact: true });
  }

  /** The status of an entry's row: `rowStatus('T-shirt', 'draft')`. */
  rowStatus(rowText: string, status: 'draft' | 'published' | 'modified'): Locator {
    return this.row(rowText).getByRole('status', { name: status });
  }

  /** The text of a list with no entry. */
  get emptyState(): Locator {
    return this.page.getByText('No content found');
  }

  /** The title of the list: the content type's display name. */
  heading(displayName: string): Locator {
    return this.page.getByRole('heading', { name: displayName, level: 1, exact: true });
  }

  /** By uid and display name: `goto('api::article.article', 'Article')`. */
  async goto(uid: string, displayName: string) {
    await this.page.goto(`/admin/content-manager/collection-types/${uid}`);
    await expect(this.heading(displayName)).toBeVisible();
  }

  /** Through the main navigation and the Content Manager menu: `open('Products')`. */
  async open(displayName: string) {
    await new Navigation(this.page).openContentManager(displayName);
    await expect(this.heading(displayName)).toBeVisible();
  }

  /** Opens the create view of an entry (EditViewPage). */
  async createEntry() {
    await this.createEntryLink.click();
  }

  /** Searches the list for a term, from the Search button of its toolbar. */
  async search(displayName: string, term: string) {
    await this.page.getByRole('button', { name: 'Search', exact: true }).click();
    const searchbox = this.page.getByRole('searchbox', { name: `Search for ${displayName}` });
    await searchbox.fill(term);
    await searchbox.press('Enter');
  }

  /** A row of the list, by the text of one of its cells. */
  row(cellText: string): Locator {
    return this.rows.filter({
      has: this.page.getByRole('gridcell', { name: cellText, exact: true }),
    });
  }

  /** Opens an entry's edit view (EditViewPage) by clicking a cell of its row. */
  async openEntry(cellText: string) {
    await this.page.getByRole('gridcell', { name: cellText, exact: true }).click();
  }

  /** The checkbox of an entry's row, to select it for a bulk action. */
  rowCheckbox(cellText: string): Locator {
    return this.row(cellText).getByRole('checkbox');
  }

  /** With entries selected: the Publish button of the bulk actions, which lists them first. */
  async bulkPublish() {
    // The toolbar's Publish button shows above the list, before any other one.
    await this.page.getByRole('button', { name: 'Publish', exact: true }).first().click();
  }

  /**
   * The header cell of a column, by its label: clicking it sorts the list, and its `aria-sort`
   * tells the order (`ascending`, `descending`).
   */
  columnHeader(label: string): Locator {
    return this.page
      .getByRole('main')
      .getByRole('row')
      .filter({ has: this.page.getByRole('checkbox', { name: 'Select all entries' }) })
      .getByRole('gridcell', { name: label, exact: true });
  }

  /** The checkbox of the header row that selects every entry of the page. */
  get selectAll(): Locator {
    return this.page.getByRole('main').getByRole('checkbox', { name: 'Select all entries' });
  }

  /** A bulk action of the toolbar, shown once entries are selected: `Publish`, `Delete`… */
  bulkAction(name: string): Locator {
    return this.page.getByRole('main').getByRole('button', { name, exact: true });
  }

  /** A link of the pagination: `Go to next page`, `Go to previous page`, `Go to page 2`. */
  paginationLink(name: string): Locator {
    return this.page
      .getByRole('navigation', { name: 'Pagination' })
      .getByRole('link', { name, exact: true });
  }

  /** Opens the Configure the view page (ListConfigurationPage) from the View settings menu. */
  async configureView() {
    await this.page.getByRole('button', { name: 'View settings' }).click();
    await this.page.getByRole('link', { name: 'Configure the view' }).click();
  }

  /** The rows of the entries, without the header row, in the order of the list. */
  get entryRows(): Locator {
    return this.rows.filter({
      hasNot: this.page.getByRole('checkbox', { name: 'Select all entries' }),
    });
  }

  /** The Create new entry link of the header. */
  get createEntryLink(): Locator {
    // The list shows this link twice when it has no entry: in its header and in the empty state.
    return this.page.getByRole('link', { name: 'Create new entry' }).first();
  }

  /**
   * Selects every entry of the page and waits for the bulk actions to render, for a check that
   * one is absent. They render after the selection: the bar's descriptions update through effects
   * and a 60 ms throttle (`DescriptionComponentRenderer`), so a check right after the click would
   * pass before they show. The throttle's leading call renders the first update at once, and two
   * frames cover it; an action that only showed on a later, trailing update would not be covered.
   */
  async selectAllEntries() {
    await this.selectAll.check();
    await expect(this.selectAll).toBeChecked();
    await twoFrames(this.page);
  }

  /** The row actions menu button of an entry's row. */
  rowActionsButton(cellText: string): Locator {
    return this.row(cellText).getByRole('button', { name: 'Row actions' });
  }

  /** Duplicates an entry from its row actions menu (`Duplicate`). */
  async duplicate(cellText: string) {
    await this.rowActionsButton(cellText).click();
    await this.page.getByRole('menuitem', { name: 'Duplicate' }).click();
  }

  /**
   * The dialog `Duplicate` shows when an entry can't be duplicated directly (a unique field): it
   * lists the fields to change, and its `Create` link opens a pre-filled create view.
   */
  get duplicateDialog(): Locator {
    return this.page.getByRole('dialog', { name: 'Duplicate' });
  }

  /** A text of the `Duplicate` dialog: its message, or a field to change (`slug`). */
  duplicateDialogText(text: string | RegExp): Locator {
    return this.duplicateDialog.getByText(text);
  }

  /** The `Duplicate` dialog's heading. */
  get duplicateDialogHeading(): Locator {
    return this.duplicateDialog.getByRole('heading', { name: 'Duplicate' });
  }

  /** The `Duplicate` dialog's `Cancel` button. */
  get duplicateDialogCancel(): Locator {
    return this.duplicateDialog.getByRole('button', { name: 'Cancel' });
  }

  /** The `Duplicate` dialog's `Create` link, to the pre-filled create view. */
  get duplicateDialogCreate(): Locator {
    return this.duplicateDialog.getByRole('link', { name: 'Create', exact: true });
  }
}
