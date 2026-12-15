import { expect, type Locator, type Page } from '@playwright/test';

import { ConfirmDialog } from '../../components';
import { adminResponse } from '../responses';

import { SkippedEntriesDrawer } from './skipped-entries-drawer';

/** Releases (EE) > a release: its entries, grouped, and its Publish, Edit and Delete actions. */
export class ReleaseDetailsPage {
  readonly publishButton: Locator;

  readonly createFromSkippedButton: Locator;

  /** The menu of the header with Edit and Delete, only on a release that hasn't run. */
  readonly menuButton: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.publishButton = page.getByRole('button', { name: 'Publish', exact: true });
    this.createFromSkippedButton = page.getByRole('button', {
      name: 'Create release from skipped entries',
      exact: true,
    });
    this.menuButton = page.getByRole('button', { name: 'Release edit and delete menu' });
  }

  /** By id: a full load, so it shows releases created through the API since the admin loaded. */
  async goto(releaseId: number) {
    await this.page.goto(`/admin/plugins/content-releases/${releaseId}`);
    await expect(this.page.getByRole('heading', { level: 1 })).toBeVisible();
  }

  /** The release's title. */
  heading(name: string): Locator {
    return this.page.getByRole('heading', { name });
  }

  /** A text of the page, by its exact text: `Blocked`, `Released 1 of 3 entries`. */
  text(text: string): Locator {
    return this.page.getByText(text, { exact: true });
  }

  /** The name cell of an entry in the release's table. */
  entryCell(name: string): Locator {
    return this.page.getByRole('gridcell', { name, exact: true });
  }

  /** A cell of the table, by its exact name: the action (`Publish`) or the status (`Done`). */
  cell(name: string): Locator {
    return this.page.getByRole('gridcell', { name, exact: true });
  }

  /** The action cell of a pending entry: its publish / unpublish choice. */
  get actionChoiceCell(): Locator {
    return this.page.getByRole('gridcell', { name: 'publish unpublish' });
  }

  /**
   * The rows of the table, in order, the header row included. Assert their order with
   * `toContainText([...])`.
   */
  get rows(): Locator {
    return this.page.getByRole('row');
  }

  /** The table row of an entry. */
  entryRow(name: string): Locator {
    return this.page.getByRole('row').filter({ has: this.entryCell(name) });
  }

  /** A text of an entry's row, by its exact text: its status (`Done`, `Ready`). */
  entryText(name: string, text: string): Locator {
    return this.entryRow(name).getByText(text, { exact: true });
  }

  /** The Open entry link of an entry's row. */
  openEntryLink(name: string): Locator {
    return this.entryRow(name).getByRole('link', { name: 'Open entry' });
  }

  /** The "Why <entry> was skipped / isn't ready" button of an entry's row. */
  reasonButton(name: string, why: 'was skipped' | 'isn’t ready'): Locator {
    return this.entryRow(name).getByRole('button', { name: `Why ${name} ${why}` });
  }

  /** The buttons of the skipped entries' reasons. */
  get skippedReasonButtons(): Locator {
    return this.page.getByRole('button', { name: /was skipped$/ });
  }

  /** The popover a reason button opens. */
  get reasonDialog(): Locator {
    return this.page.getByRole('dialog');
  }

  /** A text of the reason popover, by its exact text. */
  reasonText(text: string): Locator {
    return this.reasonDialog.getByText(text, { exact: true });
  }

  /** The Go to entry link of the reason popover. */
  get reasonEntryLink(): Locator {
    return this.reasonDialog.getByRole('link', { name: 'Go to entry' });
  }

  /** Closes the reason popover with Escape. */
  async closeReason() {
    await this.page.keyboard.press('Escape');
    await expect(this.reasonDialog).toBeHidden();
  }

  /**
   * A tab filtering the entries, named "Label (count)" when it shows a count. With `count`, only
   * the tab showing exactly that count matches. The name mirrors the English
   * `content-releases.pages.ReleaseDetails.tab.label-with-count` message: a change there breaks
   * this.
   */
  tab(label: string, count?: number): Locator {
    if (count !== undefined) {
      return this.page.getByRole('tab', { name: `${label} (${count})`, exact: true });
    }

    const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    return this.page.getByRole('tab', { name: new RegExp(`^${escapedLabel}( \\(\\d+\\))?$`) });
  }

  /** A separator of the table's groups: a content type, a locale or an action. */
  group(name: string): Locator {
    return this.page.getByRole('separator', { name, exact: true });
  }

  /** Groups the entries by `Content-Types`, `Locales` or `Actions`. */
  async groupBy(option: string) {
    await this.page.getByLabel('Group by').click();
    await this.page.getByRole('option', { name: option }).click();
  }

  /** The publish / unpublish choice of a pending entry. */
  actionRadio(name: string, action: 'Publish' | 'Unpublish'): Locator {
    return this.entryRow(name).getByRole('radio', { name: action, exact: true });
  }

  /** Changes a pending entry's action, and waits for the release to save it. */
  async setAction(name: string, action: 'Publish' | 'Unpublish') {
    const updated = adminResponse(this.page, 'PUT', /^\/content-releases\/\d+\/actions\/\d+$/);
    // The radio is visually hidden: a user clicks its label, the option's text
    await this.entryRow(name)
      .getByRole('radiogroup', { name: 'action' })
      .getByText(action, { exact: true })
      .click();
    await updated;
  }

  /** Opens an entry in the Content Manager, from its row's actions (shown on hover). */
  async openEntry(name: string) {
    const row = this.entryRow(name);
    await row.hover();
    await row.getByRole('link', { name: 'Open entry' }).click();
  }

  /** Removes an entry from the release, from its row's actions (shown on hover). */
  async removeEntry(name: string) {
    const row = this.entryRow(name);
    await row.hover();
    await row.getByRole('button', { name: 'Remove from release' }).click();
  }

  /** Publishes the release and waits for the run. */
  async publish() {
    const published = adminResponse(this.page, 'POST', /^\/content-releases\/\d+\/publish$/);
    await this.publishButton.click();
    await published;
  }

  /** Renames the release from the Edit dialog of the header menu. */
  async rename(name: string) {
    await this.menuButton.click();
    await this.page.getByRole('menuitem', { name: 'Edit' }).click();
    const dialog = this.page.getByRole('dialog', { name: 'Edit release' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('textbox', { name: 'Release name' }).fill(name);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
  }

  /** Deletes the release from the header menu, and waits for the releases list. */
  async delete() {
    await this.menuButton.click();
    await this.page.getByRole('menuitem', { name: 'Delete' }).click();
    await new ConfirmDialog(this.page).confirm();
    await expect(this.page).toHaveURL(/\/admin\/plugins\/content-releases$/);
  }

  /** The link of an empty release to the Content Manager. */
  async openContentManager() {
    await this.page.getByRole('link', { name: 'Open the Content Manager' }).click();
    await expect(this.page).toHaveURL(/\/admin\/content-manager\/collection-types\//);
  }

  /** Opens the side panel that creates a release from the entries this release skipped. */
  async openSkippedEntriesDrawer() {
    await this.createFromSkippedButton.click();
    const drawer = new SkippedEntriesDrawer(this.page);
    // In the viewport, not just visible: unstyled, the panel renders below the page
    await expect(drawer.root).toBeInViewport();
    return drawer;
  }
}
