import { expect, type Locator, type Page } from '@playwright/test';

/** A day as the date input takes it (`MM/DD/YYYY`), and an optional time (`HH:mm`). */
export interface DateFilterValue {
  day: string;
  time?: string;
}

/**
 * Content Manager > a collection type: the Filters button of the list and its popover. A filter
 * applied shows as a tag (a button that removes it), named after it: `name contains Lasso`.
 */
export class ListFilters {
  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** The popover the Filters button opens. */
  private get popover(): Locator {
    return this.page.getByRole('dialog').filter({
      has: this.page.getByRole('combobox', { name: 'Select field' }),
    });
  }

  /** Opens the popover and picks the field, then the operator when one is given. */
  private async start(field: string, operator?: string) {
    await this.page.getByRole('button', { name: 'Filters', exact: true }).click();
    await this.popover.getByRole('combobox', { name: 'Select field' }).click();
    await this.page.getByRole('option', { name: field, exact: true }).click();
    if (operator) {
      await this.popover.getByRole('combobox', { name: 'Select filter' }).click();
      await this.page.getByRole('option', { name: operator, exact: true }).click();
    }
  }

  private async submit() {
    await this.popover.getByRole('button', { name: 'Add filter' }).click();
    await expect(this.popover).toBeHidden();
  }

  /** Filters a text field: `addText('name', 'Lasso', 'contains')`. The operator is `is` by default. */
  async addText(field: string, value: string, operator?: string) {
    await this.start(field, operator);
    await this.popover.getByRole('textbox', { name: field, exact: true }).fill(value);
    await this.submit();
  }

  /** Filters on the Draft & Publish status: `addStatus('Draft (never published)')`. */
  async addStatus(option: string) {
    await this.start('Status');
    await this.popover.getByRole('combobox', { name: 'Status', exact: true }).click();
    await this.page.getByRole('option', { name: option, exact: true }).click();
    await this.submit();
  }

  /**
   * Filters a date-time field on a day and, when given, a minute: `addDateTime('createdAt', 'is',
   * { day: '12/01/2026', time: '09:30' })`. The time input is enabled once a day is picked.
   */
  async addDateTime(field: string, operator: string, { day, time }: DateFilterValue) {
    await this.start(field, operator);
    // Clicking opens the calendar: Enter then picks the typed day instead of submitting the form
    const dateInput = this.page.getByRole('combobox', { name: `${field} date` });
    await dateInput.click();
    await dateInput.pressSequentially(day);
    await this.page.keyboard.press('Enter');
    const timeInput = this.timeInput(field);
    // The picked date enables the time
    await expect(timeInput).toBeEnabled();
    if (time) {
      await timeInput.click();
      await timeInput.pressSequentially(time);
      await this.page.keyboard.press('Enter');
      // The typed time is kept when the field loses focus
      await timeInput.blur();
      await expect(timeInput).toHaveValue(time);
    }
    await this.submit();
  }

  /**
   * The time input of a date-time filter, in the open popover. Not scoped to the popover: while
   * its list of times is open, the rest of the popover is hidden from the accessibility tree.
   */
  timeInput(field: string): Locator {
    return this.page.getByRole('combobox', { name: `${field} time (optional)` });
  }

  /**
   * The tag of an applied filter, by its name (`documentId is …`, `Status is draft`) or a pattern
   * (`/^createdAt is .+:/`). Clicking it removes the filter.
   */
  tag(name: string | RegExp): Locator {
    return typeof name === 'string'
      ? this.page.getByRole('button', { name, exact: true })
      : this.page.getByRole('button', { name });
  }
}
