import { expect, type Locator, type Page } from '@playwright/test';

import { Navigation } from '../components';

import { twoFrames } from './frames';
import { escapeRegExp } from './regexp';
import { adminResponse } from './responses';

/** The endpoint of the user's widget layout. */
const LAYOUT = /^\/admin\/homepage\/layout$/;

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

  /**
   * Reloads the page and returns once it shows the saved widget layout. Until the layout loads,
   * the page shows the default widgets, so a check right after a reload could see those.
   */
  async reload() {
    // Wait for the layout from here only: the page also fetches it after each save.
    await this.page.reload({ waitUntil: 'commit' });
    const layout = await adminResponse(this.page, 'GET', LAYOUT);
    await layout.finished();
    await twoFrames(this.page);
  }

  /** Through the Home link of the main navigation. */
  async open() {
    await new Navigation(this.page).mainLink('Home').click();
  }

  /** A widget, by its title: `Profile`, `Project statistics`, `Last activity`. */
  widget(title: string) {
    return this.page.getByRole('region', { name: title, exact: true });
  }

  /** The rows of a widget's table, in order: assert their order with `toContainText([...])`. */
  widgetRows(title: string) {
    return this.widget(title).getByRole('row');
  }

  /** A cell of a widget's table, in the row with this text: `widgetCell(title, 'Q1', /ready/)`. */
  widgetCell(title: string, rowText: string, name: string | RegExp) {
    return this.widgetRows(title).filter({ hasText: rowText }).getByRole('gridcell', { name });
  }

  /**
   * A key statistic of the `Project statistics` widget, by its label (`Entries`, `Content-Types`):
   * the box of its label and count, whose text is `Entries12`. The widget has no list or table
   * around them, and the count has no name: the box is the one element whose whole text is the
   * label followed by a number.
   */
  statistic(label: string): Locator {
    return this.widget('Project statistics').getByText(new RegExp(`^${escapeRegExp(label)}\\d+$`));
  }

  /** The count of a key statistic, once the widget has loaded it. */
  async statisticCount(label: string): Promise<number> {
    const statistic = this.statistic(label);
    await expect(statistic).toBeVisible();
    return Number((await statistic.textContent())!.slice(label.length));
  }

  /** The link in a widget's header: `widgetLink('Profile', 'Profile settings')`. */
  widgetLink(title: string, name: string) {
    return this.widget(title).getByRole('link', { name, exact: true });
  }

  /** A row of a widget's table, by position: `widgetRow('Assigned to me', 0)` is the first. */
  widgetRow(title: string, index: number) {
    return this.widget(title).getByRole('row').nth(index);
  }

  /** A cell of a widget's row, by position: `widgetRowCell('Assigned to me', 0, /draft/i)`. */
  widgetRowCell(title: string, index: number, name: string | RegExp) {
    return this.widgetRow(title, index).getByRole('gridcell', { name });
  }

  /**
   * Removes a widget from the page, with its Delete button (shown on hover). Returns once the
   * layout is saved: the page removes the widget before that.
   */
  async deleteWidget(title: string) {
    const widget = this.widget(title);
    await widget.hover();
    const saved = adminResponse(this.page, 'PUT', LAYOUT);
    await widget.getByRole('button', { name: 'Delete', exact: true }).click();
    await saved;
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

  /** Adds a widget from the open "Add Widget" dialog. Returns once the layout is saved. */
  async addWidget(title: string) {
    const saved = adminResponse(this.page, 'PUT', LAYOUT);
    await this.addableWidget(title).click();
    await saved;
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
      /** The `Done` mark of a completed task. */
      done: (name: string) =>
        this.page.getByRole('listitem', { name, exact: true }).getByText('Done', { exact: true }),
      /** The progress of the tour, as the overview shows it (`25% completed`): `progress('25%')`. */
      progress: (percent: string) => this.page.getByText(`${percent} completed`, { exact: true }),
      /** A link of a task, by name: the `Read documentation` link of the deploy task. */
      link: (task: string, name: string) =>
        this.page
          .getByRole('listitem', { name: task, exact: true })
          .getByRole('link', { name, exact: true }),
      /** The `Start` link of a task, which opens its tour: `start('Create your schema')`. */
      start: (name: string) =>
        this.page.getByRole('listitem', { name, exact: true }).getByRole('link', { name: 'Start' }),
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
