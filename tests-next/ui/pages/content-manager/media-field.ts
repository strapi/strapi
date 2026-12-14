/// <reference lib="dom" />
import { expect, type JSHandle, type Locator, type Page } from '@playwright/test';

import { dispatchDrag, dropFiles, filesDataTransfer } from '../media-library/drop-files';
import { UploadProgressDialog } from '../media-library/upload-progress-dialog';

import { escapeRegExp } from './relation-field';

/**
 * A field of the edit view, by its label, that holds `inner`.
 *
 * Media, Blocks and component fields have no role or accessible name that groups their label with their
 * controls (a design-system `Field.Root` is a plain `div`), and every media field has an
 * `Add asset` button. So this is the one structural lookup of the suite: the innermost `div`
 * holding both the label and `inner` (an element only the field's root holds). The outer wrappers hold them too and come first in document
 * order, hence `.last()`. A label is the attribute name, then `*` when required, or the count of
 * a repeatable component: `lineup (2)` (`ComponentField`).
 */
export const editViewField = (page: Page, label: string, inner: Locator) =>
  page
    .locator('div')
    .filter({
      has: page.locator('label', {
        hasText: new RegExp(`^${escapeRegExp(label)}\\*?(\\u00a0\\(\\d+\\))?$`),
      }),
    })
    .filter({ has: inner })
    .last();

/** A media field (single or multiple) of the Content Manager edit view. */
export class MediaField {
  readonly root: Locator;

  readonly addAssetButton: Locator;

  /** "Drag & drop an asset here": the empty field. */
  readonly dropZone: Locator;

  /** Multiple media: the carousel shows the cards in view, these arrows page through the rest. */
  readonly previousSlideButton: Locator;

  readonly nextSlideButton: Locator;

  /** The progress dialog of the field's uploads. */
  readonly uploadProgress: UploadProgressDialog;

  private readonly page: Page;

  private readonly label: string;

  constructor(page: Page, label: string) {
    this.page = page;
    this.label = label;
    // Its hidden file input sits at the root of the field (the label and the `Add asset` menu
    // share a header row, which isn't the whole field).
    this.root = editViewField(page, label, page.locator('input[type="file"]'));
    this.addAssetButton = this.root.getByRole('button', { name: 'Add asset' });
    this.dropZone = this.root.getByText('Drag & drop an asset here');
    this.previousSlideButton = this.root.getByRole('button', { name: 'Previous slide' });
    this.nextSlideButton = this.root.getByRole('button', { name: 'Next slide' });
    this.uploadProgress = new UploadProgressDialog(page);
  }

  /** The asset picker dialog of the field. */
  get picker() {
    return this.page.getByRole('dialog', { name: `Add asset for ${this.label}` });
  }

  /** Add asset > Browse library: the asset picker. */
  async openAssetPicker() {
    await this.addAssetButton.click();
    await this.page.getByRole('menuitem', { name: 'Browse library' }).click();
    await expect(this.picker).toBeVisible();
  }

  /** A tab of the open picker: `Browse assets`, `Selected assets` (with the count). */
  pickerTab(name: string) {
    return this.picker.getByRole('tab', { name });
  }

  /** Confirms the picker's selection. */
  async confirmPicker() {
    await this.picker.getByRole('button', { name: 'Confirm' }).click();
  }

  /** In the open picker: (de)selects an asset by its name. */
  async pickAsset(name: string) {
    await this.picker.getByRole('button', { name, exact: true }).click();
  }

  /** Add asset > Upload from device, then the files in the OS file picker. */
  async uploadFromDevice(files: string | string[]) {
    await this.addAssetButton.click();
    const chooser = this.page.waitForEvent('filechooser');
    await this.page.getByRole('menuitem', { name: 'Upload from device' }).click();
    await (await chooser).setFiles(files);
  }

  /** Drops files on the field's drop zone. */
  async dropFiles(files: string | string[]) {
    await dropFiles(this.page, this.dropZone, files);
  }

  /** Single media: the edit button of the asset. */
  editButton(asset: string) {
    return this.root.getByRole('button', { name: `Edit ${asset}` });
  }

  removeButton(asset: string) {
    return this.root.getByRole('button', { name: `Remove ${asset}` });
  }

  /** Multiple media: each card opens its actions from a "More actions" menu. */
  cardMenuButton(asset: string) {
    return this.root.getByRole('button', { name: `More actions for ${asset}` });
  }
}

/** A Blocks field of the edit view: its editor and what it renders. */
export class BlocksField {
  readonly root: Locator;

  /** The editable area. */
  readonly editor: Locator;

  private readonly page: Page;

  /** The block type select of the toolbar (`Text`, `Code block`…), named after the field. */
  readonly blockType: Locator;

  private readonly label: string;

  private dragged?: JSHandle<DataTransfer>;

  constructor(page: Page, label: string) {
    this.page = page;
    this.label = label;
    // The toolbar's block-type select carries the field's name.
    this.root = editViewField(page, label, page.getByRole('combobox', { name: label }));
    this.editor = this.root.getByRole('textbox');
    this.blockType = this.root.getByRole('toolbar').getByRole('combobox', { name: label });
  }

  /** Turns the block of the caret into another type, from the toolbar: `Code block`… */
  async setBlockType(name: string) {
    await this.blockType.click();
    await this.page.getByRole('option', { name, exact: true }).click();
  }

  /**
   * The language select of the code block of the caret (`Plain text`, `Fortran`…), shown in the
   * editor while the caret is in a code block, and named after the field.
   */
  get codeLanguage(): Locator {
    return this.editor.getByRole('combobox', { name: this.label, exact: true });
  }

  /** Picks the language of the code block of the caret. */
  async setCodeLanguage(name: string) {
    await this.codeLanguage.click();
    await this.page.getByRole('option', { name, exact: true }).click();
  }

  /** A code block of the editor, by its text: click it to put the caret in it. */
  codeBlock(text: string): Locator {
    return this.editor.getByRole('code').filter({ hasText: text });
  }

  /** "Drop to upload and insert", while files are dragged over the editor. */
  get dropMessage() {
    return this.root.getByText('Drop to upload and insert');
  }

  /** Drags files over the editor, without dropping them: see `drop`. */
  async dragFilesOver(files: string | string[]) {
    this.dragged = await filesDataTransfer(this.page, files);
    await dispatchDrag(this.editor, this.dragged, { drop: false });
  }

  /** Drops the files of `dragFilesOver`. */
  async drop() {
    if (!this.dragged) {
      throw new Error('Nothing dragged over the Blocks editor: call dragFilesOver first.');
    }
    await this.editor.dispatchEvent('drop', { dataTransfer: this.dragged });
  }

  image(name: string) {
    return this.root.getByRole('img', { name });
  }
}
