import type { Locator, Page } from '@playwright/test';

import { HomePage } from '../home-page';

/**
 * The widgets the Content Manager adds to the home page (HomePage): `Last edited entries`,
 * `Last published entries` and the `Entries` chart.
 */
export class EntriesWidgets {
  readonly lastEdited: Locator;

  readonly lastPublished: Locator;

  /** The `Entries` chart: a donut with one arc per status, and their legend. */
  readonly chart: Locator;

  /** The tooltip of the chart's focused arc: `3 Draft`. */
  readonly chartTooltip: Locator;

  constructor(page: Page) {
    const home = new HomePage(page);
    this.lastEdited = home.widget('Last edited entries');
    this.lastPublished = home.widget('Last published entries');
    this.chart = home.widget('Entries');
    // Other tooltips can be open too: the Home link's, under the pointer after a click on it.
    this.chartTooltip = page
      .getByRole('tooltip')
      .filter({ hasText: /^\d+ (Draft|Modified|Published)$/ });
  }

  /**
   * The latest row of a list widget (`lastEdited`, `lastPublished`). The widgets list their
   * entries latest first, so the first row is the one the widget shows as the latest.
   */
  latestRow(widget: Locator): Locator {
    return widget.getByRole('row').first();
  }

  /** A row of a list widget, by a text of the entry: its title or its status. */
  row(widget: Locator, text: string): Locator {
    return widget.getByRole('row').filter({ hasText: text });
  }

  /** A cell of a row, by its name: the entry's title, or its status `Draft`, `Published`… */
  cell(row: Locator, name: string | RegExp): Locator {
    return row.getByRole('gridcell', { name });
  }

  /** A label of the chart's legend: `Draft`, `Modified`, `Published` (only those counted). */
  legend(label: string): Locator {
    return this.chart.getByText(label, { exact: true });
  }

  /**
   * Focuses an arc of the chart, which shows its tooltip. The arcs are `<circle>` elements with
   * no accessible name, in the order of the legend (draft, modified, published), so an arc is
   * found by its place: the one selector of the widget that isn't a role.
   */
  async focusArc(index: number) {
    await this.chart.locator('circle').nth(index).focus();
  }
}
