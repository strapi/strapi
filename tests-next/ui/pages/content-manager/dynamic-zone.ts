import { expect, type Locator, type Page } from '@playwright/test';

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

  /**
   * Opens the menu of a component's tile in the picker, by the display names of its category and
   * component: `openComponentMenu('Match', 'Player')`, expanding the category when it is collapsed
   * (the picker opens with its first one expanded). On a collection type the tile opens a menu:
   * an empty component, or a copy of an existing one.
   */
  async openComponentMenu(category: string, component: string) {
    await this.addComponentButton.click();
    const categoryButton = this.page.getByRole('button', { name: category, exact: true });
    if ((await categoryButton.getAttribute('aria-expanded')) !== 'true') {
      await categoryButton.click();
    }
    await this.page
      .getByRole('region', { name: category, exact: true })
      .getByRole('button', { name: component, exact: true })
      .click();
  }

  /**
   * Opens the copy dialog of a component (`Use existing content…` in the menu of its tile in the
   * picker), by the display names of its category and component.
   */
  async useExistingComponent(category: string, component: string) {
    await this.openComponentMenu(category, component);
    await this.page.getByRole('menuitem', { name: 'Use existing content…' }).click();
  }

  /**
   * Adds a component above or below another one, from the latter's `More actions` menu:
   * `Add component above` > the component.
   */
  async insert(
    relativeTo: string | RegExp,
    position: 'above' | 'below',
    component: string | RegExp
  ) {
    const item = this.item(relativeTo);
    await expect(item).toHaveCount(1);
    await item.getByRole('button', { name: 'More actions' }).click();
    await this.page.getByRole('menuitem', { name: `Add component ${position}` }).click();
    // Radix nested menus: a real click opens the sub-menu, the leaf item takes a dispatched click.
    await this.page.getByRole('menuitem', { name: component }).dispatchEvent('click');
  }

  /**
   * Moves a component up the zone with the keyboard, from its `Drag` button: Space grabs it, each
   * ArrowUp moves it one place, Space drops it.
   */
  async moveUp(header: string | RegExp, places = 1) {
    const drag = this.item(header).getByRole('button', { name: 'Drag' });
    await drag.focus();
    await drag.press('Space');
    for (let place = 0; place < places; place += 1) {
      await drag.press('ArrowUp');
    }
    await drag.press('Space');
  }
}
