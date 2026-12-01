import { expect, type Locator, type Page } from '@playwright/test';

import { Notifications } from '../../components';
import { adminResponse } from '../responses';
import { DraftRelationsDialog } from './draft-relations-dialog';

const PREVIEW_URL = /\/preview($|\?)/;

/**
 * Content Manager > an entry > Preview: the page the `Open preview` link of the edit view opens,
 * for content types the app's preview handler gives a URL to (see `setup/server/preview.js`).
 */
export class PreviewPage {
  /** The `Open preview` link of the edit view's side panel. */
  readonly openLink: Locator;

  /** The iframe that shows the preview URL. */
  readonly iframe: Locator;

  /** The tabs of a content type with draft and publish. */
  readonly draftTab: Locator;

  readonly publishedTab: Locator;

  /** The Publish button: the one of the Entry panel in advanced preview (EE), the header's else. */
  readonly publishButton: Locator;

  /** The Save button of the form, in advanced preview (EE). */
  readonly saveButton: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.openLink = page.getByRole('link', { name: 'Open preview' });
    this.iframe = page.getByTitle('Preview');
    this.draftTab = page.getByRole('tab', { name: /^Draft$/i });
    this.publishedTab = page.getByRole('tab', { name: /^Published$/i });
    this.publishButton = page.getByRole('button', { name: 'Publish', exact: true });
    this.saveButton = page.getByRole('button', { name: 'Save', exact: true });
  }

  /**
   * Opens the preview from the edit view of an entry, and waits for its URL.
   *
   * The side panel re-renders while the document queries settle: a click can land on a link
   * that is replaced before the event dispatches, and nothing happens (seen on Firefox in CI). So
   * click again until the preview route is reached.
   */
  async open() {
    await expect(async () => {
      if (!PREVIEW_URL.test(this.page.url())) {
        await this.openLink.click();
      }
      await expect(this.page).toHaveURL(PREVIEW_URL, { timeout: 5_000 });
    }).toPass({ timeout: 15_000 });
    // The preview page has a status (Draft…) and the entry's title, like the edit view: wait for
    // something only the preview shows.
    await expect(this.closeLink).toBeVisible();
  }

  /**
   * The answer to the edit view's request for a preview URL (204 when the handler gives none).
   * Start waiting before opening the entry: the `Open preview` link shows, or not, after it.
   */
  previewUrlResponse(uid: string) {
    return adminResponse(this.page, 'GET', new RegExp(`/content-manager/preview/url/${uid}$`));
  }

  /** The `Close preview` link, back to the edit view. */
  get closeLink(): Locator {
    return this.page.getByRole('link', { name: 'Close preview' });
  }

  /** Closes the preview, back to the edit view. */
  async close() {
    await this.closeLink.click();
    await expect(this.page).not.toHaveURL(PREVIEW_URL);
  }

  /** The `Copy preview link` button of the header. */
  get copyLinkButton(): Locator {
    return this.page.getByRole('button', { name: 'Copy preview link' });
  }

  /** Copies the preview link, waits for the `Copied preview link` notification and closes it. */
  async copyLink() {
    await this.copyLinkButton.click();
    await new Notifications(this.page).dismiss('Copied preview link');
  }

  /** The entry's title in the header. */
  heading(title: string | RegExp): Locator {
    return this.page.getByRole('heading', { name: title });
  }

  /** The status badge of the document: `status('draft')`, `status('published')`. */
  status(name: string | RegExp): Locator {
    return this.page.getByRole('status', { name });
  }

  /**
   * The tooltip of the disabled `Open preview` link, once hovered (`hoverDisabledOpenLink`):
   * `Please save to open the preview`.
   */
  tooltip(text: string | RegExp): Locator {
    return this.page.getByRole('tooltip', { name: text });
  }

  /**
   * Hovers the disabled `Open preview` link. It has `pointer-events: none` (the tooltip is on its
   * wrapper), so the hover skips the checks that the link itself receives the pointer: the mouse
   * still moves over it, and the wrapper below shows the tooltip.
   */
  async hoverDisabledOpenLink() {
    await this.openLink.hover({ force: true });
  }

  /** Switches the preview to a tab (`draftTab`, `publishedTab`) and waits for it to be selected. */
  async selectTab(tab: Locator) {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }

  /** Saves the form (advanced preview, EE), waits for `Saved document` and closes it. */
  async save() {
    await this.saveButton.click();
    await new Notifications(this.page).dismiss('Saved document');
  }

  /**
   * Publishes the entry from the preview, waits for `Published document` and closes it.
   *
   * An entry whose relations point to drafts asks for a confirmation first (`1 linked entry is
   * still in draft…`) where the page knows those relations: in advanced preview (EE), which loads
   * the form like the edit view. The CE preview has no form and publishes at once. So wait for
   * whichever comes first, and confirm when it is the dialog.
   */
  async publish() {
    const notifications = new Notifications(this.page);
    const confirm = new DraftRelationsDialog(this.page).publishButton;
    await this.publishButton.click();
    await expect(confirm.or(notifications.get('Published document'))).toBeVisible();
    if (await confirm.isVisible()) {
      await confirm.click();
    }
    await notifications.dismiss('Published document');
  }
}
