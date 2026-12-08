import { expect, type Locator, type Page } from '@playwright/test';

import { Navigation } from '../../components';

/** A schedule picked in the release form: a day of the date picker and an option of the time. */
export interface ReleaseSchedule {
  date: Date;
  /** An option of the time combobox, e.g. '08:00' */
  time: string;
}

/** Releases (EE): the list of releases, and the New release side panel. */
export class ReleasesPage {
  readonly heading: Locator;

  readonly newReleaseButton: Locator;

  readonly newReleaseDialog: Locator;

  /** The releases table's data rows: the header row has no release link. In the list's order. */
  readonly rows: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Releases', level: 1 });
    this.newReleaseButton = page.getByRole('button', { name: 'New release' });
    this.newReleaseDialog = page.getByRole('dialog', { name: 'New release' });
    this.rows = page.getByRole('row').filter({ has: page.getByRole('link') });
  }

  async goto() {
    await this.page.goto('/admin/plugins/content-releases');
    await expect(this.heading).toBeVisible();
  }

  /** Through the Releases link of the main navigation. */
  async open() {
    await new Navigation(this.page).mainLink('Releases').click();
    await expect(this.heading).toBeVisible();
  }

  releaseLink(name: string): Locator {
    return this.page.getByRole('link', { name, exact: true });
  }

  /** The row of a release, by its exact name. */
  row(name: string): Locator {
    return this.rows.filter({ has: this.releaseLink(name) });
  }

  /** A text of a release's row, by its exact text: `Not scheduled`. */
  rowText(name: string, text: string): Locator {
    return this.row(name).getByText(text, { exact: true });
  }

  /** The relative time of a release's schedule, whose `title` tells the absolute one. */
  scheduleTime(name: string): Locator {
    return this.row(name).getByRole('time');
  }

  /** The "N releases" count under the title. ICU plural copy, so whitespace is matched loosely. */
  releaseCount(count: number): Locator {
    return this.page.getByText(new RegExp(`^${count}\\s+releases?$`));
  }

  /** Opens a release's details page (ReleaseDetailsPage) from its link. */
  async openRelease(name: string) {
    await this.releaseLink(name).click();
    await expect(this.page).toHaveURL(/\/admin\/plugins\/content-releases\/\d+/);
  }

  async goToNextPage() {
    await this.page.getByRole('link', { name: /go to next page/i }).click();
    await expect(this.page).toHaveURL(/page=2/);
  }

  /**
   * Creates a release from the "New release" side panel, then waits for its details page.
   * Without a schedule, the release is created unscheduled.
   */
  async createRelease(name: string, schedule?: ReleaseSchedule) {
    await this.newReleaseButton.click();
    await expect(this.newReleaseDialog).toBeVisible();
    await this.newReleaseDialog.getByRole('textbox', { name: 'Release name' }).fill(name);

    if (schedule) {
      await this.newReleaseDialog.getByRole('combobox', { name: 'Date' }).click();
      const dateLabel = schedule.date.toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      });
      await this.page.getByLabel(dateLabel).click();
      await this.newReleaseDialog.getByRole('combobox', { name: /^time$/i }).click();
      await this.page.getByRole('option', { name: schedule.time }).click();
    } else {
      await this.newReleaseDialog
        .getByRole('checkbox', { name: "I don't have a release date yet" })
        .check();
    }

    await this.newReleaseDialog.getByRole('button', { name: 'Create release' }).click();
    await expect(this.page).toHaveURL(/\/admin\/plugins\/content-releases\/\d+/);
    await expect(this.page.getByRole('heading', { name })).toBeVisible();
  }
}
