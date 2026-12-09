import { URL } from 'node:url';

import { expect, type Locator, type Page } from '@playwright/test';

import { Navigation } from '../../components/navigation';
import { escapeRegExp } from '../content-manager/relation-field';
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

  /** The builder's menu: content types, components, their Create buttons and Save. */
  readonly menu: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.menu = page.getByRole('navigation', { name: 'Content-Type Builder' });
    this.saveButton = this.menu.getByRole('button', { name: 'Save' });
    this.restartOverlay = page.getByRole('heading', { name: 'Waiting for restart' });
  }

  heading(name: string | RegExp): Locator {
    return this.page.getByRole('heading', {
      name,
      exact: typeof name === 'string' ? true : undefined,
      level: 1,
    });
  }

  /** Opens the builder from the main navigation. It shows the first content type, `Article`. */
  async openHome() {
    await new Navigation(this.page).mainLink('Content-Type Builder').click();
    await expect(this.menu).toBeVisible();
  }

  /** Opens a content type or component from the menus, by display name (`Products`, `Dog`). */
  async open(name: string) {
    await this.openHome();
    await this.menuLink(name).click();
    await expect(this.heading(name)).toBeVisible();
  }

  /** A content type or component of the builder's menu, by display name. */
  menuLink(name: string): Locator {
    return this.menu.getByRole('link', { name, exact: true });
  }

  /** A folder of the builder's menu, by name. */
  menuFolder(name: string): Locator {
    return this.menu.getByRole('button', { name, exact: true });
  }

  text(text: string): Locator {
    return this.page.getByText(text);
  }

  /** A step of the builder's guided tour, by its title: `Welcome to the Content-Type Builder!`. */
  tourStep(title: string): Locator {
    return this.page.getByRole('dialog', { name: title });
  }

  /** The `Next` button of the guided tour's current step. */
  get tourNextButton(): Locator {
    return this.page.getByRole('button', { name: 'Next' });
  }

  /** The prompt of the Strapi AI chat, which the tour opens when AI is enabled. */
  get aiChatInput(): Locator {
    return this.page.getByRole('textbox', { name: 'Ask Strapi AI...' });
  }

  /** The dialog that adds or edits a field. */
  get fieldDialog(): FieldDialog {
    return new FieldDialog(this.page);
  }

  /** The dialog of a content type or component's own settings: name, options, delete. */
  get typeDialog(): TypeDialog {
    return new TypeDialog(this.page);
  }

  /**
   * A field of the open content type or component, by name: its row in the list of fields. The
   * row's text is the field's name and type (`title Text`, `seo Component (Seo)`).
   */
  field(name: string): Locator {
    return this.page.getByRole('button', { name, exact: true });
  }

  /** The `Delete <field>` button of a field's row. */
  deleteFieldButton(name: string): Locator {
    return this.page.getByRole('button', { name: `Delete ${name}`, exact: true });
  }

  /**
   * Opens the dialog of an existing field. A component field lists its own fields under its row,
   * with their own `Edit` buttons (`seo` has a `title` too): the type's field comes first.
   */
  async editField(name: string) {
    await this.page
      .getByRole('button', { name: `Edit ${name}`, exact: true })
      .first()
      .click();
    await expect(this.fieldDialog.root).toBeVisible();
  }

  /**
   * Deletes a field from its row. A field that conditions depend on asks first: the dialog
   * stays open for the test (`ConfirmDialog`).
   */
  async deleteField(name: string) {
    await this.deleteFieldButton(name).click();
  }

  /** Opens the dialog of the open content type or component's own settings. */
  async editType() {
    await this.page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(this.typeDialog.root).toBeVisible();
  }

  /**
   * Adds a field of a type, as the type picker names it: `Text`, `Boolean`, `Enumeration`…
   * The dialog stays open on its settings. A relation's settings have no `Name` box (two
   * `Field name` boxes instead): use `addRelation`.
   */
  async addField(type: string) {
    await this.openTypePickerBelowFields();
    await this.fieldDialog.pickType(type);
    await expect(this.fieldDialog.name).toBeVisible();
  }

  /** Adds a relation field, from the button under the fields. The dialog stays open. */
  async addRelation() {
    await this.openTypePickerBelowFields();
    await this.fieldDialog.pickType('Relation');
    await expect(this.fieldDialog.relationName('this')).toBeVisible();
  }

  /**
   * The button under the fields of a content type, by its kind. A component field has its own
   * (`addFieldToComponentButton`).
   */
  addFieldBelowButton(kind: 'collection' | 'single'): Locator {
    return this.page.getByRole('button', { name: `Add another field to this ${kind} type` });
  }

  /** The `Add another field to this component` buttons: one under each component field. */
  get addFieldToComponentButton(): Locator {
    return this.page.getByRole('button', { name: 'Add another field to this component' });
  }

  /** The `Add a component` button of a dynamic zone field. */
  get addComponentToZoneButton(): Locator {
    return this.page.getByRole('button', { name: 'Add a component', exact: true });
  }

  private async openTypePickerBelowFields() {
    await this.page
      .getByRole('button', { name: /^Add another field to this (collection|single) type$/ })
      .click();
  }

  /**
   * Opens the type picker from the `Add another field` button: the one above the fields of the
   * open content type or component, or the one of the field dialog's footer, which keeps the
   * field being edited and starts the next one.
   */
  async addAnotherField() {
    // A dialog hides the page from the accessibility tree, so only one of the two matches.
    await this.page.getByRole('button', { name: 'Add another field', exact: true }).click();
    await expect(this.fieldDialog.typePicker).toBeVisible();
  }

  /** The `Add new field` button of a content type or component that has no field yet. */
  get addNewFieldButton(): Locator {
    return this.page.getByRole('button', { name: 'Add new field' }).first();
  }

  /**
   * Opens the type picker of a new content type or component, which has no field yet. Its
   * `Add new field` button shows twice, above the empty list and in it: either one does.
   */
  async addNewField() {
    await this.addNewFieldButton.click();
    await expect(this.fieldDialog.typePicker).toBeVisible();
  }

  /** Opens the type picker of the component field shown on the page, from its own button. */
  async addFieldToComponent() {
    await this.addFieldToComponentButton.click();
    await expect(this.fieldDialog.typePicker).toBeVisible();
  }

  /**
   * Starts a content type from the menu: `New Collection-Type` or `New Single-Type`, then its
   * first item. The dialog opens on its basic settings.
   */
  async startContentType(kind: 'collection' | 'single') {
    const label = kind === 'single' ? 'New Single-Type' : 'New Collection-Type';
    await this.menu.getByRole('button', { name: label }).click();
    await this.page.getByRole('menuitem', { name: label }).click();
    await expect(this.typeDialog.root).toBeVisible();
  }

  /** Starts a component from the menu. The dialog opens on its basic settings. */
  async startComponent() {
    await this.menu.getByRole('button', { name: 'Create new component' }).click();
    await expect(this.typeDialog.root).toBeVisible();
  }

  /** Creates a folder of collection types, from the `New Collection-Type` menu. */
  async createFolder(name: string) {
    await this.menu.getByRole('button', { name: 'New Collection-Type' }).click();
    await this.page.getByRole('menuitem', { name: 'New folder' }).click();
    const input = this.page.getByRole('textbox', { name: 'Folder name' });
    await input.fill(name);
    await input.press('Enter');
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

/**
 * The dialog of a content type or component's own settings: the one that creates it
 * (`Create a collection type`, a new component) and the one its `Edit` button opens.
 */
export class TypeDialog {
  readonly root: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole('dialog');
  }

  /** The dialog's title: `Create a collection type`, `Edit Article`… */
  title(name: string): Locator {
    return this.root.getByRole('heading', { name, level: 2 });
  }

  get displayName(): Locator {
    return this.root.getByRole('textbox', { name: 'Display name' });
  }

  get singularId(): Locator {
    return this.root.getByRole('textbox', { name: 'API ID (Singular)' });
  }

  get pluralId(): Locator {
    return this.root.getByRole('textbox', { name: 'API ID (Plural)' });
  }

  tab(name: 'Basic settings' | 'Advanced settings'): Locator {
    return this.root.getByRole('tab', { name });
  }

  /** A setting of the advanced tab, such as `Draft & publish` or `Internationalization`. */
  checkbox(name: string): Locator {
    return this.root.getByRole('checkbox', { name });
  }

  /** A validation message under a field of the dialog. */
  error(text: string): Locator {
    return this.root.getByText(text);
  }

  /** Picks an existing folder of the content type. */
  async selectFolder(name: string) {
    await this.root
      .getByRole('combobox', { name: 'Select a folder or enter a value to create a new one' })
      .click();
    await this.page.getByRole('option', { name }).click();
  }

  /**
   * Turns a setting of the advanced tab on or off. Turning `Draft & publish` or
   * `Internationalization` off asks first: `confirm` answers `Yes, disable`.
   */
  async toggle(name: string, { confirm = false }: { confirm?: boolean } = {}) {
    await this.tab('Advanced settings').click();
    await this.checkbox(name).click();
    if (confirm) {
      await this.page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Yes, disable' })
        .click();
    }
  }

  /** Goes to the fields of a new content type or component: its first field is still to add. */
  async continue() {
    await this.root.getByRole('button', { name: 'Continue' }).click();
  }

  /** Closes the dialog with the settings as set, until the schema is saved. */
  async finish() {
    await this.root.getByRole('button', { name: 'Finish', exact: true }).click();
    await expect(this.root).toBeHidden();
  }

  /**
   * Deletes the content type or component, until the schema is saved. The admin asks with the
   * browser's own confirm, accepted here.
   */
  async delete() {
    this.page.once('dialog', (dialog) => dialog.accept());
    await this.root.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(this.root).toBeHidden();
  }
}

/** The kind of a relation, as the relation dialog's buttons set it. */
export type RelationKind =
  'oneWay' | 'oneToOne' | 'oneToMany' | 'manyToOne' | 'manyToMany' | 'manyWay';

/** The dialog of a field: its type picker, name, settings tabs and buttons. */
export class FieldDialog {
  readonly root: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole('dialog');
  }

  /** The heading of the type picker: `Select a field for your collection type`… */
  get typePicker(): Locator {
    return this.root.getByRole('heading', { name: /^Select a field for your / });
  }

  /**
   * Picks a type in the picker, as it names it: `Text`, `Rich text (Blocks)`, `Dynamic zone`…
   * Each button's name is the type followed by its description.
   */
  async pickType(type: string) {
    await this.root
      .getByRole('tabpanel')
      .getByRole('button', { name: new RegExp(`^${escapeRegExp(type)} `) })
      .click();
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

  textbox(name: string): Locator {
    return this.root.getByRole('textbox', { name, exact: true });
  }

  /**
   * Picks a radio by its title, as a user does: each radio is a card whose title and description
   * cover the input itself.
   */
  async choose(title: string) {
    await this.root.getByText(title, { exact: true }).click();
  }

  /** Picks an option of a select of the dialog, by the start of its name: `('Type', 'date')`. */
  async select(label: string, option: string) {
    await this.root.getByRole('combobox', { name: label }).click();
    await this.page
      .getByRole('option', { name: new RegExp(`^${escapeRegExp(option)}\\b`) })
      .click();
  }

  /**
   * The button of a relation kind. `manyToOne` and `manyWay` are both named `has many`: the
   * admin tells them apart by `data-relation-type` only, which the locator adds.
   */
  relationKind(kind: RelationKind): Locator {
    return this.root.getByRole('button').and(this.page.locator(`[data-relation-type="${kind}"]`));
  }

  /**
   * The two `Field name` boxes of a relation: the field on this side (`name`), and on the
   * target's side (`targetAttribute`, disabled for a one-way relation). Both have the same
   * label: their `name` attribute tells them apart, as in `EditViewPage.textFieldAt`.
   */
  relationName(side: 'this' | 'target'): Locator {
    return this.root
      .getByRole('textbox', { name: 'Field name', exact: true })
      .and(this.page.locator(`[name="${side === 'this' ? 'name' : 'targetAttribute'}"]`));
  }

  /**
   * Picks the content type a relation points to, from its menu. The menu's button is named after
   * the current target, whichever it is: it is the dialog's only button that opens a menu.
   */
  async selectRelationTarget(target: string) {
    await this.root.getByRole('button').and(this.page.locator('[aria-haspopup="menu"]')).click();
    await this.page.getByRole('menuitem', { name: target, exact: true }).click();
  }

  /**
   * Picks an icon of a new component, through the icon search. Each icon is a visually hidden
   * radio under its picture, which has no name: the radio is picked with the keyboard.
   */
  async selectIcon(icon: string) {
    await this.root.getByRole('button', { name: 'Search icon button' }).click();
    await this.root.getByRole('searchbox', { name: 'Search for an icon' }).fill(icon);
    await this.root.getByRole('radio', { name: `Select ${icon} icon`, exact: true }).press('Space');
  }

  get category(): Locator {
    return this.root.getByRole('combobox', {
      name: 'Select a category or enter a name to create a new one',
    });
  }

  /** Picks an existing category of a new component, by the name its option shows. */
  async selectCategory(name: string) {
    await this.category.click();
    await this.page.getByRole('option', { name, exact: true }).click();
  }

  /** Picks an existing component in the `Select a component` box of a component field. */
  async selectComponent(name: string | RegExp) {
    await this.root.getByRole('combobox', { name: 'Select a component' }).click();
    await this.page.getByRole('option', { name }).click();
  }

  /** A button of the dialog's footer, by its exact name: `Configure the component`, `Finish`. */
  button(name: string): Locator {
    return this.root.getByRole('contentinfo').getByRole('button', { name, exact: true });
  }

  /** Closes the dialog with the field as set, until the schema is saved. */
  async finish() {
    await this.button('Finish').click();
    await expect(this.root).toBeHidden();
  }
}
