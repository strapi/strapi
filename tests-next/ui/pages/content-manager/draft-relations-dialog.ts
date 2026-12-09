import type { Locator, Page } from '@playwright/test';

/**
 * The dialog the Content Manager opens before it publishes an entry whose relations point to
 * drafts. Its text and buttons depend on the relations:
 *
 * - a bidirectional many-to-many to a draft (`m2m`): `1 linked entry is still in draft`… the link
 *   shows on the live site once that entry is published. Confirm with `Publish`.
 * - any other relation to a draft (`xToOne`): `This entry is related to 1 draft entry`… the
 *   relation is not included in the published version. Confirm with `Publish without relations`.
 * - both (`mixed`): the `xToOne` text, with the `many-to-many link`, and only
 *   `Publish without relations`.
 *
 * Bulk publishing from the list view asks with the same `Confirmation` dialog.
 */
export class DraftRelationsDialog {
  readonly root: Locator;

  /** Confirms a `m2m` dialog (and the bulk publish one). */
  readonly publishButton: Locator;

  /** Confirms an `xToOne` or `mixed` dialog. */
  readonly publishWithoutRelationsButton: Locator;

  readonly cancelButton: Locator;

  /** `1 linked entry is still in draft`: the `m2m` text. */
  readonly linkedDraftText: Locator;

  /** `This entry is related to 1 draft entry`: the `xToOne` and `mixed` text. */
  readonly relatedDraftText: Locator;

  /** `…will not be included in the published version`: the `xToOne` and `mixed` text. */
  readonly notIncludedText: Locator;

  /** `…many-to-many link…`: what the `mixed` text adds. */
  readonly manyToManyText: Locator;

  /** `…will appear on the live site once that entry is published`: the `m2m` text. */
  readonly appearsOnceLiveText: Locator;

  constructor(page: Page) {
    this.root = page.getByRole('alertdialog', { name: 'Confirmation' });
    this.publishButton = this.root.getByRole('button', { name: 'Publish', exact: true });
    this.publishWithoutRelationsButton = this.root.getByRole('button', {
      name: 'Publish without relations',
    });
    this.cancelButton = this.root.getByRole('button', { name: 'Cancel' });
    this.linkedDraftText = this.root.getByText(/linked entr(y|ies) (is|are) still in draft/);
    this.relatedDraftText = this.root.getByText(/related to .* draft entr/);
    this.notIncludedText = this.root.getByText(/not be included in the published version/);
    this.manyToManyText = this.root.getByText(/many-to-many link/);
    this.appearsOnceLiveText = this.root.getByText(
      /will appear on the live site once that entry is published/
    );
  }

  /** A text of the dialog: `text(/1 linked entry is still in draft/)`. */
  text(text: string | RegExp): Locator {
    return this.root.getByText(text);
  }
}
