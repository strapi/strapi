import { URL } from 'node:url';

import { expect, type Locator, type Page } from '@playwright/test';

import { ConfirmDialog, Notifications } from '../../components';

import { DraftRelationsDialog } from './draft-relations-dialog';
import { DynamicZone } from './dynamic-zone';
import { localeCode, localeUrl } from './locale-url';
import { RelationModal } from './relation-modal';

/** Content Manager > an entry: the edit view. */
export class EditViewPage {
  /** The Publish button of the Entry panel. */
  readonly publishButton: Locator;

  /** The Save button of the Entry panel. */
  readonly saveButton: Locator;

  /** The locale switcher of a localized entry (i18n), in the header. */
  readonly locales: Locator;

  /** The menu of the Entry panel: Unpublish, Discard changes, bulk locale actions… */
  readonly documentActionsButton: Locator;

  /** The menu of the header: Edit the model, Configure the view, Delete entry… */
  readonly headerActionsButton: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.publishButton = page.getByRole('button', { name: 'Publish', exact: true });
    this.saveButton = page.getByRole('button', { name: 'Save', exact: true });
    this.locales = page.getByRole('combobox', { name: 'Locales' });
    this.documentActionsButton = page.getByRole('button', { name: 'More document actions' });
    this.headerActionsButton = page.getByRole('button', { name: 'More actions', exact: true });
  }

  /** A text field of the entry, by its label (the attribute name by default). */
  textField(label: string): Locator {
    return this.page.getByRole('textbox', { name: label, exact: true });
  }

  /** A boolean field of the entry, by its label. */
  checkbox(label: string): Locator {
    return this.page.getByRole('checkbox', { name: label, exact: true });
  }

  /** A relation field of the entry, by its label. */
  relationField(label: string): Locator {
    return this.page.getByRole('combobox', { name: label, exact: true });
  }

  /**
   * A text field by its path in the form: `textFieldAt('title')` for the entry's own title,
   * `textFieldAt('seo.title')` for its SEO component's, `textFieldAt('variations.0.name')`. The
   * accessibility tree doesn't tell them apart: a component's fields are named after their
   * attribute, with no group around them, so `textField('title')` matches both.
   */
  textFieldAt(path: string): Locator {
    return this.page.getByRole('textbox').and(this.page.locator(`[name="${path}"]`));
  }

  /**
   * A text of the form, such as the label of a repeatable component: `text('variations (3)')`.
   * `exact: false` finds it in a longer text: a required field's label ends with `*`.
   */
  text(text: string, { exact = true }: { exact?: boolean } = {}): Locator {
    return this.page.getByText(text, { exact });
  }

  /**
   * Adds an empty component to a dynamic zone, from its picker: `addEmptyComponent(
   * 'variationBlocks', 'Product', 'variations')`, expanding the category when it is collapsed
   * (the picker opens with its first one expanded). On a collection type the component's tile
   * opens a menu: an empty component, or a copy of an existing one.
   */
  async addEmptyComponent(zone: string, category: string, component: string) {
    await new DynamicZone(this.page, zone).openComponentMenu(category, component);
    // Named `Empty component Start with blank fields`.
    await this.page.getByRole('menuitem', { name: 'Empty component' }).click();
  }

  /**
   * Expands or collapses a component of a dynamic zone or repeatable component, by its header:
   * `Product carousel - 23/24 kits`.
   *
   * Returns once the component's content has finished sliding open or closed (a 320 ms height
   * animation): a field inside it keeps moving until then, so a click right after the toggle can
   * land beside its target. On CI WebKit a relation combobox clicked mid-animation opened its
   * listbox under the pointer, and the release picked `Create a relation`.
   */
  async toggleComponent(name: string | RegExp) {
    const trigger = this.page.getByRole('button', { name, exact: true });
    await trigger.click();
    await trigger.evaluate(async (button) => {
      const content = document.getElementById(button.getAttribute('aria-controls') ?? '');
      await Promise.all(
        (content?.getAnimations() ?? []).map((animation) => animation.finished.catch(() => {}))
      );
    });
  }

  /**
   * A text field of an expanded component of a dynamic zone, by the component's header and the
   * field's label: `componentTextField(/Product carousel/, 'title')`.
   */
  componentTextField(component: string | RegExp, label: string): Locator {
    return this.page
      .getByRole('region', { name: component })
      .getByRole('textbox', { name: label, exact: true });
  }

  /** The item of a dynamic zone that holds a field. */
  dynamicZoneItem(field: Locator): Locator {
    return this.page.getByRole('listitem').filter({ has: field });
  }

  /** Picks an entry in a relation field: `addRelation('products', 'T-shirt')`. */
  async addRelation(field: string, entryTitle: string) {
    await this.relationField(field).click();
    await this.page.getByRole('option', { name: entryTitle }).click();
  }

  /** An entry a relation field points to, by its title (a button that opens it). */
  relation(entryTitle: string): Locator {
    return this.page.getByRole('button', { name: entryTitle, exact: true });
  }

  /**
   * The lock icon of a field shared by all locales (i18n), on a locale other than the default
   * one. Hover it for its tooltip. It is `aria-hidden` and can't be focused, and its text is only
   * in a visually hidden span: nothing in the accessibility tree triggers the tooltip, so this is
   * the one selector of the page that isn't a role (with `textFieldAt`): the icon next to the
   * field's label.
   */
  sharedFieldLock(label: string): Locator {
    return this.page.locator(`label:has-text("${label}") + * svg`);
  }

  /** The tooltip of a shared field's lock icon, by its text. */
  tooltip(text: string): Locator {
    return this.page.getByRole('tooltip', { name: text });
  }

  /**
   * The text that tells a field is shared by all locales (i18n), next to the lock icon: visually
   * hidden, read by screen readers. Scope it to a part of the form with `.filter`/`has`.
   */
  get sharedFieldText(): Locator {
    return this.page.getByText(/This value is common to all locales/i);
  }

  /** The button of the header that unlocks the shared fields on a secondary locale (i18n). */
  get editSharedFieldsButton(): Locator {
    return this.page.getByRole('button', { name: 'Edit shared fields' });
  }

  /** The dialog that asks before unlocking the shared fields: `Edit fields common to all locales?` */
  get editSharedFieldsDialog(): Locator {
    return this.page.getByRole('alertdialog').filter({
      has: this.page.getByRole('heading', { name: 'Edit fields common to all locales?' }),
    });
  }

  /** The button of the header that locks the shared fields again (i18n). */
  get keepSharedFieldsLockedButton(): Locator {
    return this.page.getByRole('button', { name: 'Keep shared fields locked' });
  }

  /** A button of the form, by its exact name: `button('Add an entry')`, `button('Delete')`. */
  button(name: string, options: { disabled?: boolean } = {}): Locator {
    return this.page.getByRole('button', { name, exact: true, ...options });
  }

  /** A notification, such as `Saved document` after a save. */
  notification(text: string): Locator {
    return this.page.getByRole('status').filter({ hasText: text });
  }

  /** Saves the entry. A new entry's URL then ends with its documentId. */
  async save() {
    await this.saveButton.click();
  }

  /** Saves the entry, waits for the `Saved document` notification and closes it. */
  async saveAndWait() {
    await this.save();
    await new Notifications(this.page).dismiss('Saved document');
  }

  /** Publishes the entry, waits for the `Published document` notification and closes it. */
  async publishAndWait() {
    await this.publishButton.click();
    await new Notifications(this.page).dismiss('Published document');
  }

  /**
   * Publishes an entry whose relations point to drafts: Strapi asks first, and the entry is
   * published without them. Waits for the `Published document` notification.
   */
  async publishWithoutRelations() {
    await this.publishButton.click();
    await this.page
      .getByRole('alertdialog', { name: 'Confirmation' })
      .getByRole('button', { name: 'Publish without relations' })
      .click();
    await new Notifications(this.page).dismiss('Published document');
  }

  /** The Regenerate button of a UID field. */
  get regenerateButton(): Locator {
    return this.page.getByRole('button', { name: 'Regenerate' });
  }

  /** Goes back to the list view, with the Back link of the header. */
  async back() {
    await this.page.getByRole('link', { name: 'Back' }).click();
  }

  /**
   * The entry's title: the value of its main field. Exact: a new locale of the `UK Shop` single
   * type is titled `Shop`.
   */
  heading(title: string) {
    return this.page.getByRole('heading', { name: title, level: 1, exact: true });
  }

  /** Waits for the edit view of an entry, by its title (`Create an entry` for a new one). */
  async waitFor(title: string) {
    await expect(this.heading(title)).toBeVisible();
  }

  /** The documentId of the open entry, from the URL. */
  documentId() {
    const id = new URL(this.page.url()).pathname.split('/').pop();
    if (!id) {
      throw new Error(`No documentId in ${this.page.url()}`);
    }
    return id;
  }

  /** An option of the open locale switcher: `localeOption('Spanish (es)')`. */
  localeOption(name: string): Locator {
    return this.page.getByRole('option', { name });
  }

  /**
   * The option of the open locale switcher for a locale the entry doesn't have yet, named
   * `Create French (fr) locale`: disabled when the user can't create in that locale.
   */
  createLocaleOption(name: string): Locator {
    return this.page.getByRole('option', { name: `Create ${name} locale` });
  }

  /** Every option of the open locale switcher. */
  get localeOptions(): Locator {
    return this.page.getByRole('option');
  }

  /**
   * Switches the entry to another locale, from the locale switcher of the header, and waits for
   * the URL and the switcher to show it. Wait for the entry's title (`waitFor`) before using the
   * form: the other locale's document loads after.
   */
  async switchLocale(name: string) {
    await this.locales.click();
    await this.localeOption(name).click();
    await expect(this.page).toHaveURL(localeUrl(localeCode(name)));
    await expect(this.locales).toHaveText(name);
  }

  /** An action of the Entry panel menu, once open: `documentAction('Unpublish')`. */
  documentAction(name: string): Locator {
    return this.page.getByRole('menuitem', { name, exact: true });
  }

  /** Opens the Entry panel menu and picks an action: `Publish multiple locales`… */
  async openDocumentAction(name: string) {
    await this.documentActionsButton.click();
    await this.documentAction(name).click();
  }

  /**
   * Opens a menu (`documentActionsButton`, `headerActionsButton`) from the keyboard, to close it
   * with `closeMenu`. A click leaves the pointer on the trigger, whose `More actions` tooltip then
   * opens over the menu, and the next Escape closes the tooltip instead of the menu.
   */
  async openMenu(trigger: Locator) {
    await trigger.press('Enter');
    await expect(this.page.getByRole('menu')).toBeVisible();
  }

  /**
   * Closes the menu opened with `openMenu` with Escape and waits for it to be gone: while a menu
   * is open, the rest of the page is hidden from the accessibility tree.
   */
  async closeMenu() {
    await this.page.keyboard.press('Escape');
    await expect(this.page.getByRole('menu')).toBeHidden();
  }

  /** An action of the header menu, once open: `headerAction('Edit the model')`. */
  headerAction(name: string): Locator {
    return this.page.getByRole('menuitem', { name, exact: true });
  }

  /**
   * Deletes one locale of the entry (`Delete entry (Spanish (es))` in the header menu), waits for
   * the `Deleted document` notification and closes it.
   */
  async deleteLocale(name: string) {
    await this.headerActionsButton.click();
    await this.headerAction(`Delete entry (${name})`).click();
    await new ConfirmDialog(this.page).confirm();
    await new Notifications(this.page).dismiss('Deleted document');
  }

  /** An enumeration field of the entry, by its label. */
  enumField(label: string): Locator {
    return this.page.getByRole('combobox', { name: label, exact: true });
  }

  /**
   * An option of the open enumeration field: a value, or `Choose here`, which clears the field
   * and is disabled when the field is required.
   */
  enumOption(value: string): Locator {
    return this.page.getByRole('option', { name: value, exact: true });
  }

  /** Picks a value in an enumeration field: `selectEnum('personality', 'playful')`. */
  async selectEnum(label: string, value: string) {
    await this.enumField(label).click();
    await this.enumOption(value).click();
  }

  /** The `There are validation errors in your document` notification of a failed save or publish. */
  get validationErrors(): Locator {
    return this.page.getByRole('alert').filter({ hasText: 'There are validation errors' });
  }

  /**
   * Adds an empty entry to a repeatable component, by the component's attribute name:
   * `addRepeatableEntry('links')`. Its first entry comes from the `No entry yet. Click to add
   * one.` button, a name every empty component field shares and nothing in the accessibility
   * tree ties to its field: this is the one CSS selector of the page, the button next to the
   * field's label (`links (0)`). On a collection type the button opens a menu:
   * an empty entry, or a copy of an existing one.
   */
  async addRepeatableEntry(name: string) {
    const label = this.page
      .locator(':scope > div label')
      .filter({ hasText: new RegExp(`^${name}\\s\\(\\d+\\)$`) });
    await this.page.locator('div').filter({ has: label }).locator(':scope > button').click();
    // Named `Empty entry Start with blank fields`.
    await this.page.getByRole('menuitem', { name: 'Empty entry' }).click();
  }

  /**
   * A tab of a draft-and-publish entry: its `Draft` version or its `Published` one. The tabs are
   * named in lower case (`published`), hence no `exact`.
   */
  tab(name: 'Draft' | 'Published'): Locator {
    return this.page.getByRole('tab', { name });
  }

  /** A date field of the entry, by its label: a combobox that opens a date picker. */
  dateField(label: string): Locator {
    return this.page.getByRole('combobox', { name: label, exact: true });
  }

  /** An error notification, such as `There are validation errors in your document…`. */
  errorNotification(text: string | RegExp): Locator {
    return this.page.getByRole('alert').filter({ hasText: text });
  }

  /** Waits for an error notification and closes it. */
  async dismissError(text: string | RegExp) {
    const item = this.page.getByRole('listitem').filter({ has: this.errorNotification(text) });
    await expect(item).toBeVisible();
    await item.getByRole('button', { name: 'Close' }).click();
    await expect(item).toBeHidden();
  }

  /**
   * The status of the entry, in the header: `documentStatus('modified')`. The entries of its
   * relation fields show the same statuses below it, so the header's is the first.
   */
  documentStatus(status: 'draft' | 'published' | 'modified'): Locator {
    return this.page.getByRole('main').getByRole('status', { name: status, exact: true }).first();
  }

  /**
   * Publishes an entry whose relations point to drafts: Strapi asks first (`1 linked entry is
   * still in draft…`), and publishes on confirm. Waits for the `Published document` notification.
   */
  async publishConfirmingDraftRelations() {
    await this.publishButton.click();
    await this.confirmPublish();
  }

  /** The error under a field of the form: `fieldError('This value is required')`. */
  fieldError(text: string): Locator {
    return this.page.getByRole('paragraph').filter({ hasText: text });
  }

  /** Picks a day of the current month in the date picker of a date field. */
  async pickDate(label: string, date: Date) {
    await this.dateField(label).click();
    const day = date.toLocaleString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
    await this.page.getByRole('gridcell', { name: day }).click();
  }

  /** Publishes from the open confirmation dialog, and waits for the document to be published. */
  async confirmPublish() {
    await new DraftRelationsDialog(this.page).publishButton.click();
    await new Notifications(this.page).dismiss('Published document');
  }

  /**
   * Publishes an entry whose relations point to drafts: Strapi asks first (`1 linked entry is
   * still in draft…`), and the Publish button of the dialog confirms. Waits for the `Published
   * document` notification and closes it.
   */
  async publishWithDraftRelations() {
    await this.publishButton.click();
    await new DraftRelationsDialog(this.page).publishButton.click();
    await new Notifications(this.page).dismiss('Published document');
  }

  /**
   * Opens a related entry from its relation (`relation`): the relation modal, then its
   * `Go to entry` button, which opens the related entry's edit view.
   */
  async goToRelation(entryTitle: string) {
    await this.relation(entryTitle).click();
    await new RelationModal(this.page).goToEntryButton.click();
  }

  /**
   * Deletes the entry (`Delete entry` in the header menu) and waits for the `Deleted document`
   * notification. It isn't closed: on WebKit its Close button can keep moving while the page
   * goes back to the list, and the click never lands.
   */
  async deleteEntry() {
    await this.headerActionsButton.click();
    await this.page.getByRole('menuitem', { name: /^Delete entry/ }).click();
    await new ConfirmDialog(this.page).confirm();
    await expect(new Notifications(this.page).get('Deleted document')).toBeVisible();
  }
}
