import { URL } from 'node:url';

import { expect, type Locator, type Page } from '@playwright/test';

import { Navigation } from '../../components/navigation';
import { adminResponse } from '../responses';

/**
 * The Content-Type Builder, on one content type or component (`/admin/plugins/content-type-builder
 * /content-types/<uid>`). Saving writes the schema files and restarts the server: a test that
 * saves needs `test.use({ changesSchema: true })` (see the README, "Tests that change the
 * schema").
 */
export class ContentTypeBuilderPage {
  /** The Save button of the builder's menu: it saves every change of the session. */
  readonly saveButton: Locator;

  /** The overlay the admin shows from the save until the restarted server answers. */
  readonly restartOverlay: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.saveButton = page
      .getByRole('navigation', { name: 'Content-Type Builder' })
      .getByRole('button', { name: 'Save' });
    this.restartOverlay = page.getByRole('heading', { name: 'Waiting for restart' });
  }

  heading(name: string): Locator {
    return this.page.getByRole('heading', { name, exact: true, level: 1 });
  }

  /** Opens a content type from the menus, by display name (`Products`, `Dog`). */
  async open(name: string) {
    await new Navigation(this.page).mainLink('Content-Type Builder').click();
    await this.page
      .getByRole('navigation', { name: 'Content-Type Builder' })
      .getByRole('link', { name, exact: true })
      .click();
    await expect(this.heading(name)).toBeVisible();
  }

  text(text: string): Locator {
    return this.page.getByText(text);
  }

  /** The dialog that adds or edits a field. */
  get fieldDialog(): FieldDialog {
    return new FieldDialog(this.page);
  }

  /** Opens the dialog of an existing field. */
  async editField(name: string) {
    await this.page.getByRole('button', { name: `Edit ${name}`, exact: true }).click();
    await expect(this.fieldDialog.root).toBeVisible();
  }

  /**
   * Adds a field of a type, as the type picker names it: `Text`, `Boolean`, `Enumeration`…
   * The dialog stays open on its settings.
   */
  async addField(type: string) {
    // The button under the fields of the content type. A component field has its own, named
    // `Add another field to this component`.
    await this.page
      .getByRole('button', { name: /^Add another field to this (collection|single) type$/ })
      .click();
    await this.fieldDialog.root.getByRole('button', { name: new RegExp(`^${type} `) }).click();
    await expect(this.fieldDialog.name).toBeVisible();
  }

  /**
   * Saves the schema and waits until the restarted server answers and the admin closes its
   * restart overlay. `renames` answers the dialog a renamed field opens.
   *
   * The wait is the admin's own: after the save, it polls `GET /content-type-builder/
   * update-schema-status` until an answer says `isUpdating: false`. The server being replaced
   * says `true` until it stops, so `false` comes from the restarted server only. Then the admin
   * fetches the new schema and permissions, and closes the overlay.
   */
  async save({ renames }: { renames?: 'preserve' | 'discard' } = {}) {
    const saved = adminResponse(this.page, 'POST', /^\/content-type-builder\/update-schema$/);
    const restarted = this.page.waitForResponse(async (res) => {
      if (new URL(res.url()).pathname !== '/content-type-builder/update-schema-status') {
        return false;
      }
      const body = await res.json().catch(() => undefined);
      return res.ok() && body?.data?.isUpdating === false;
    });

    await this.saveButton.click();
    if (renames) {
      const dialog = this.page.getByRole('dialog', { name: 'Preserve data for renamed fields?' });
      await dialog
        .getByRole('button', {
          name: renames === 'preserve' ? 'Preserve data' : "Don't preserve data",
          exact: true,
        })
        .click();
    }

    await saved;
    await restarted;
    await expect(this.restartOverlay).toBeHidden();
  }
}

/** The dialog of a field: its name, settings tabs and buttons. */
export class FieldDialog {
  readonly root: Locator;

  constructor(page: Page) {
    this.root = page.getByRole('dialog');
  }

  get name(): Locator {
    return this.root.getByRole('textbox', { name: 'Name', exact: true });
  }

  tab(name: 'Basic settings' | 'Advanced settings'): Locator {
    return this.root.getByRole('tab', { name });
  }

  checkbox(name: string): Locator {
    return this.root.getByRole('checkbox', { name });
  }

  /** A choice of the field's settings, by its title: `radio('Single media')`. */
  radio(name: string): Locator {
    return this.root.getByRole('radio', { name: new RegExp(`^${name}\\b`) });
  }

  /**
   * Picks a choice of the field's settings (`Single media`). Its card is what takes the click:
   * the radio inside has no size of its own.
   */
  async choose(name: string) {
    await this.root.getByText(name, { exact: true }).click();
    await expect(this.radio(name)).toBeChecked();
  }

  /** Closes the dialog with the field as set, until the schema is saved. */
  async finish() {
    await this.root.getByRole('button', { name: 'Finish' }).click();
    await expect(this.root).toBeHidden();
  }
}
