/// <reference lib="dom" />
import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The details drawer of an asset, opened from the Media Library page or a media
 * field of the Content Manager, and its crop & focus editor. Saves, crops and replaces report in
 * the drawer itself (`toast`), deletes in the global notifications.
 */
export class AssetDetailsDrawer {
  readonly root: Locator;

  readonly saveButton: Locator;

  readonly cropButton: Locator;

  readonly downloadButton: Locator;

  readonly copyLinkButton: Locator;

  readonly deleteButton: Locator;

  readonly replaceButton: Locator;

  /** The Location select: the folder of the asset. */
  readonly location: Locator;

  /* Crop & focus editor: a full-screen portal over the drawer, with no dialog role. */
  readonly applyCropButton: Locator;

  readonly saveCropAsCopyButton: Locator;

  readonly rotateRightButton: Locator;

  /** The image of the crop editor (the drawer's preview has the same name). */
  readonly cropImage: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    // Named after the asset once loaded ("File details" before): found by its File info section.
    this.root = page
      .getByRole('dialog')
      .filter({ has: page.getByRole('heading', { name: 'File info', exact: true }) });
    this.saveButton = this.root.getByRole('button', { name: 'Save changes' });
    this.cropButton = this.root.getByRole('button', { name: 'Crop' });
    this.downloadButton = this.root.getByRole('button', { name: 'Download' });
    this.copyLinkButton = this.root.getByRole('button', { name: 'Copy link' });
    this.deleteButton = this.root.getByRole('button', { name: 'Delete this file' });
    this.replaceButton = this.root.getByRole('button', { name: 'Replace this file' });
    this.location = this.root.getByRole('combobox', { name: 'Location' });
    this.applyCropButton = page.getByRole('button', { name: 'Apply' });
    this.saveCropAsCopyButton = page.getByRole('button', { name: 'Save as copy' });
    this.rotateRightButton = page.getByRole('button', { name: 'Rotate 90° right' });
    this.cropImage = page.getByTestId('crop-editor-image');
  }

  /** A heading of the drawer: the asset's name, `File info`. */
  heading(name: string) {
    return this.root.getByRole('heading', { name, exact: true });
  }

  /** An editable field: `File name`, `Caption`, `Alternative text`. */
  textField(label: string) {
    return this.root.getByRole('textbox', { name: label });
  }

  /** The preview image, by its accessible name (the alternative text, or the file name). */
  preview(name: string) {
    return this.root.getByRole('img', { name });
  }

  /** The inline preview of a non-image (a PDF's frame), titled with the asset name. */
  framePreview(name: string) {
    return this.root.getByTitle(name);
  }

  /** A message the drawer shows in place of a notification: `File updated`, `File replaced`… */
  toast(text: string | RegExp) {
    return this.root.getByText(text);
  }

  /**
   * The value of a "File info" detail (`Size`, `Dimensions`, `Asset ID`…). The details are
   * label/value pairs of plain text, with no role: read from the drawer's text, where each label
   * (shown in capitals) is followed by its value on the next line. `null` when absent.
   */
  async detail(label: string) {
    const text = await this.root.innerText();
    const match = text.match(new RegExp(`^${label}\\n(.+)$`, 'im'));
    return match ? match[1].trim() : null;
  }

  /** The `Dimensions` detail ("5,616 × 3,744") as numbers. */
  async dimensions() {
    const [width, height] = ((await this.detail('Dimensions')) ?? '')
      .replace(/[,\s]/g, '')
      .split(/[x×]/)
      .map(Number);
    return { width, height };
  }

  async fill(label: string, value: string) {
    await this.textField(label).fill(value);
  }

  /** Picks the folder in the Location select (`Home` for the root). */
  async selectLocation(name: string) {
    await this.location.click();
    await this.page.getByRole('option', { name, exact: true }).click();
  }

  async save() {
    await this.saveButton.click();
  }

  /**
   * Closes the drawer with Escape. Its header button is named "Close", and so is the dismiss
   * button of the toast it shows after a save: no role or name tells them apart. Escape goes
   * through the same unsaved-changes guard as the header button.
   */
  async close() {
    await this.page.keyboard.press('Escape');
    await expect(this.root).toBeHidden();
  }

  /** Delete this file, confirmed. */
  async delete() {
    await this.deleteButton.click();
    const confirm = this.page
      .getByRole('alertdialog')
      .filter({ hasText: 'Delete this media file?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Confirm' }).click();
  }

  /** Replace this file, confirmed, then the new file in the OS file picker. */
  async replace(file: string) {
    await this.replaceButton.click();
    const confirm = this.page
      .getByRole('alertdialog')
      .filter({ hasText: 'Replace this media file?' });
    await expect(confirm).toBeVisible();
    const chooser = this.page.waitForEvent('filechooser');
    await confirm.getByRole('button', { name: 'Continue' }).click();
    await (await chooser).setFiles(file);
  }

  /* --- Crop & focus editor ----------------------------------------------------------------- */

  async openCropEditor() {
    await this.cropButton.click();
    await expect(this.applyCropButton).toBeVisible();
  }

  /** Apply: replaces the original. */
  async applyCrop() {
    await this.applyCropButton.click();
  }

  /** Save as copy: a new asset in the same folder. */
  async saveCropAsCopy() {
    await this.saveCropAsCopyButton.click();
  }

  /** Closes the editor without applying. */
  async closeCropEditor() {
    await this.page.keyboard.press('Escape');
    await expect(this.applyCropButton).toBeHidden();
  }

  /** A number field of the editor (`Width (px)`, `Focal point X (px)`…). */
  cropField(label: string) {
    return this.page.getByRole('textbox', { name: label, exact: true });
  }

  /** A number field's value: rendered with the locale's group separator ("5,616"). */
  async cropNumber(label: string) {
    return Number((await this.cropField(label).inputValue()).replace(/[^\d.-]/g, ''));
  }

  /**
   * The size of the crop image and of the crop area (its parent), measured in the page: the area
   * has no role or name. `null` before the image renders.
   */
  async cropLayout() {
    return this.cropImage.evaluate((image) => {
      const area = image.parentElement;
      const editor = area?.parentElement;
      if (!area || !editor) return null;
      const box = (element: Element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      return { image: box(image), area: box(area), editor: box(editor) };
    });
  }
}
