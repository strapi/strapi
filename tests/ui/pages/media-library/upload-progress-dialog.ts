import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The upload progress dialog, shown by every upload (Media Library page, media fields, Blocks).
 * Its name follows the batch: "Uploading…", "Upload successful!", "Uploads canceled"… Uploads
 * report here only: no notification.
 */
export class UploadProgressDialog {
  readonly root: Locator;

  /** "Upload successful!", once every file of the batch is uploaded. */
  readonly success: Locator;

  constructor(page: Page) {
    this.root = page.getByRole('dialog', { name: /upload/i });
    this.success = this.root.getByRole('heading', { name: 'Upload successful!' });
  }

  /** Text of the dialog: a file name, a count ("2 files uploaded successfully"), an error. */
  text(text: string | RegExp, { exact = false } = {}) {
    return this.root.getByText(text, { exact });
  }

  /** Waits for the success state, then closes the dialog: left open, it covers the list. */
  async complete() {
    await expect(this.success).toBeVisible();
    await this.close();
  }

  async close() {
    await this.root.getByRole('button', { name: 'Close' }).click();
    await expect(this.root).toBeHidden();
  }

  /** Cancels the whole batch, from the header. */
  async cancelAll() {
    await this.root.getByRole('button', { name: 'Cancel all' }).click();
  }

  /** Retries the cancelled files (shown once a file is cancelled). */
  async retry() {
    await this.root.getByRole('button', { name: 'Retry' }).click();
  }
}
