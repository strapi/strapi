import { expect, type Locator, type Page } from '@playwright/test';

import { Navigation } from '../components';

/** Home: the greeting, the guided tour overview and the widgets. */
export class HomePage {
  /** The document title of the home page. */
  static readonly title = 'Homepage | Strapi';

  /** The "Add Widget" dialog. */
  readonly addWidgetDialog: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.addWidgetDialog = page.getByRole('dialog', { name: 'Add Widget' });
  }

  /** The `Hello <first name>` title. */
  greeting(firstname: string) {
    return this.page.getByRole('heading', { name: `Hello ${firstname}`, level: 1 });
  }

  /** By URL, as the user whose first name the greeting shows. */
  async goto(firstname: string) {
    await this.page.goto('/admin');
    await expect(this.greeting(firstname)).toBeVisible();
  }

  /** Through the Home link of the main navigation. */
  async open() {
    await new Navigation(this.page).mainLink('Home').click();
  }

  /** A widget, by its title: `Profile`, `Project statistics`, `Last activity`. */
  widget(title: string) {
    return this.page.getByRole('region', { name: title, exact: true });
  }

  /** The link in a widget's header: `widgetLink('Profile', 'Profile settings')`. */
  widgetLink(title: string, name: string) {
    return this.widget(title).getByRole('link', { name, exact: true });
  }

  /**
   * A row of a widget's table, by the text of one of its cells: `widgetRow('Assigned to me',
   * /^West Ham/)`.
   */
  widgetRow(title: string, cell: string | RegExp) {
    return this.widget(title)
      .getByRole('row')
      .filter({ has: this.page.getByRole('gridcell', { name: cell }) });
  }

  /** A cell of a widget's row: `widgetRowCell('Assigned to me', /^West Ham/, /draft/i)`. */
  widgetRowCell(title: string, row: string | RegExp, name: string | RegExp) {
    return this.widgetRow(title, row).getByRole('gridcell', { name });
  }

  /** Removes a widget from the page, with its Delete button (shown on hover). */
  async deleteWidget(title: string) {
    const widget = this.widget(title);
    await widget.hover();
    await widget.getByRole('button', { name: 'Delete', exact: true }).click();
  }

  /** Opens the "Add Widget" dialog. */
  async openAddWidget() {
    await this.page.getByRole('button', { name: 'Add Widget', exact: true }).click();
    await expect(this.addWidgetDialog).toBeVisible();
  }

  /** A widget the "Add Widget" dialog offers, by its title. */
  addableWidget(title: string) {
    return this.addWidgetDialog.getByRole('button', { name: `Select ${title} widget` });
  }

  /** Closes the "Add Widget" dialog with its Cancel button. */
  async cancelAddWidget() {
    await this.addWidgetDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  }

  /** The guided tour overview: its title, and one task of its list by name. */
  get guidedTour() {
    return {
      heading: this.page.getByRole('heading', { name: 'Discover your application!' }),
      task: (name: string) => this.page.getByRole('listitem', { name, exact: true }),
    };
  }

  /**
   * The latest row of the "Last activity" widget (EE, audit logs). The widget lists the logs
   * latest first, so the first row is the one the widget shows as the latest.
   */
  get latestActivity() {
    return this.widget('Last activity').getByRole('row').first();
  }

  /** A cell of the latest "Last activity" row: its action or its user. */
  latestActivityCell(name: string | RegExp) {
    return this.latestActivity.getByRole('gridcell', { name });
  }
}
