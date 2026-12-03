import type { Locator, Page } from '@playwright/test';

/**
 * A dynamic zone of the edit view, by its attribute name: its components, in order, and its
 * component picker.
 */
export class DynamicZone {
  /** Opens the component picker under the zone. */
  readonly addComponentButton: Locator;

  /** The components of the zone. */
  readonly items: Locator;

  private readonly page: Page;

  constructor(page: Page, name: string) {
    this.page = page;
    this.addComponentButton = page.getByRole('button', { name: `Add a component to ${name}` });
    // The zone is a list of components, each with a `More actions` menu in its header; the rows
    // of a relation field inside a component are list items too, with no such menu.
    this.items = page
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: 'More actions', exact: true }) });
  }

  /**
   * A component of the zone, by the name of its header: `Product carousel - 23/24 kits`, or
   * `Product carousel` while it has no title.
   */
  item(header: string | RegExp): Locator {
    return this.items.filter({
      has: this.page.getByRole('button', { name: header, exact: typeof header === 'string' }),
    });
  }

  /**
   * Adds a component at the end of the zone, from the picker, by its category and name:
   * `addComponent('Page-blocks', 'Product carousel')`. On a single type the component's tile adds
   * it at once (on a collection type it opens a menu: empty, or a copy of an existing one).
   */
  async addComponent(category: string, component: string) {
    await this.addComponentButton.click();
    await this.page
      .getByRole('region', { name: category, exact: true })
      .getByRole('button', { name: component, exact: true })
      .click();
  }
}
