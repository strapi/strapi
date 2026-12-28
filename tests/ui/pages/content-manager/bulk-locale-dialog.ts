import type { Locator, Page } from '@playwright/test';

/**
 * Content Manager > an entry > More document actions > Publish (or Unpublish) multiple locales
 * (i18n): the dialog that lists the locales of the document.
 */
export class BulkLocaleDialog {
  readonly root: Locator;

  /** The button that publishes (or unpublishes) the selected locales. */
  readonly submitButton: Locator;

  /** Its `Select all entries` checkbox, in the header row of the locales. */
  readonly selectAll: Locator;

  constructor(page: Page, action: 'Publish' | 'Unpublish') {
    this.root = page.getByRole('dialog', { name: `${action} multiple locales` });
    this.submitButton = this.root.getByRole('button', { name: action, exact: true });
    this.selectAll = this.root.getByRole('checkbox', { name: 'Select all entries' });
  }

  /** The row of a locale, by the text of one of its cells: `row('English (en)')`. */
  row(text: string | RegExp): Locator {
    return this.root.getByRole('row', { name: text });
  }

  /** The checkbox of a locale's row, by locale code: `select('en')`. */
  select(code: string): Locator {
    return this.root.getByRole('checkbox', { name: `Select ${code}`, exact: true });
  }

  /** The cells of the locales' status column with this text: `Already Published`, `Draft`… */
  statusCells(text: string): Locator {
    return this.root.getByRole('gridcell', { name: text, exact: true });
  }

  /** A text of the dialog: `2 entries ready to publish`. */
  text(text: string): Locator {
    return this.root.getByText(text);
  }
}
