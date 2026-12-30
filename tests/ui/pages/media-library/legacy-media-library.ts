import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The legacy Media Library: what the admin shows with `useLegacyMediaLibrary`, the
 * `legacy-media-library` app variant (`test.use({ appVariant: 'legacy-media-library' })`). The
 * current Media Library is `AssetsPage`, `AssetDetailsDrawer` and `MediaField`.
 */
export class LegacyAssetsPage {
  /** The page's `Add new assets` button (also shown in the empty state). */
  readonly addAssetsButton: Locator;

  /** The `Details` dialog of an asset, with its Delete and Replace buttons. */
  readonly detailsDialog: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.addAssetsButton = page.getByRole('button', { name: 'Add new assets' }).first();
    this.detailsDialog = page.getByRole('dialog', { name: 'Details' });
  }

  async goto() {
    await this.page.goto('/admin/plugins/upload');
    await expect(this.addAssetsButton).toBeVisible();
  }

  /** The card of an asset in the grid, by its file name. */
  asset(name: string): Locator {
    return this.page.getByRole('button', { name, exact: true });
  }

  /** Opens the `Details` dialog of an asset from its card. */
  async openAsset(name: string) {
    await this.asset(name).click();
    await expect(this.detailsDialog).toBeVisible();
  }

  /** A button of the `Details` dialog: `Delete`, `Replace Media`, `Finish`… */
  detailsButton(name: string): Locator {
    return this.detailsDialog.getByRole('button', { name, exact: true });
  }
}

/**
 * The `Add new assets` dialog, from the Media Library page or a media field: its browse step,
 * its upload step and the files waiting to be uploaded.
 */
export class LegacyUploadDialog {
  readonly root: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole('dialog', { name: 'Add new assets' });
  }

  tab(name: string): Locator {
    return this.root.getByRole('tab', { name });
  }

  button(name: string): Locator {
    return this.root.getByRole('button', { name, exact: true });
  }

  /** Picks files from the computer, from the drop zone of the upload step. */
  async addFiles(...files: string[]) {
    const chooser = this.page.waitForEvent('filechooser');
    await this.root.getByRole('button', { name: 'Drag & Drop here or' }).click();
    await (await chooser).setFiles(files);
  }

  /** Uploads the files picked with `addFiles`: `Upload 1 asset to the library`. */
  async upload(count: number) {
    await this.button(`Upload ${count} ${count === 1 ? 'asset' : 'assets'} to the library`).click();
  }
}

/** A media field of the edit view with the legacy input: the region named after the field. */
export class LegacyMediaField {
  readonly root: Locator;

  /** The empty field's drop zone, which opens the `Add new assets` dialog. */
  readonly emptyState: Locator;

  constructor(page: Page, name: string) {
    this.root = page.getByRole('region', { name, exact: true });
    this.emptyState = this.root.getByRole('button', {
      name: 'Click to add an asset or drag and drop one in this area',
    });
  }

  /** The preview of an attached asset, by its file name. */
  asset(name: string): Locator {
    return this.root.getByRole('img', { name, exact: true });
  }
}
