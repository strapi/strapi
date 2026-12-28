import { URL } from 'node:url';

import type { Page, Request, Response } from '@playwright/test';

import { expect, test } from '../../fixtures';
import { ConfirmDialog, Notifications } from '../../components';
import { EditViewPage } from '../../pages';
import { adminResponse } from '../../pages/responses';

// Regression for https://github.com/strapi/strapi/issues/28506: confirming the unpublish dialog of
// a modified entry sent one request per click, and the second failed with `Entity not found`.

const TITLE = 'Unpublish race test';
const DRAFT_TITLE = 'Unpublish race test with saved draft changes';

// Each test unpublishes the entry: it starts again from the published one.
test.use({
  resetScope: 'test',
  seedPlan: {
    entries: [
      {
        uid: 'api::article.article',
        ref: 'article',
        locale: 'en',
        status: 'published',
        data: { title: TITLE, slug: 'unpublish-race-test' },
      },
    ],
  },
});

/** The admin API path that unpublishes the entry. */
const unpublishPath = (documentId: string) =>
  new RegExp(
    `^/content-manager/collection-types/api(?:::|%3A%3A)article\\.article/${documentId}/actions/unpublish$`
  );

const isUnpublishRequest = (documentId: string) => (request: Request) =>
  request.method() === 'POST' && unpublishPath(documentId).test(new URL(request.url()).pathname);

/** Records every unpublish request the page sends, from now on. */
const recordUnpublishRequests = (page: Page, documentId: string): Request[] => {
  const requests: Request[] = [];
  page.on('request', (request) => {
    if (isUnpublishRequest(documentId)(request)) {
      requests.push(request);
    }
  });
  return requests;
};

/**
 * Opens the unpublish dialog of the modified entry: the one that asks whether to keep or replace
 * the last draft, not the direct unpublish of an entry without draft changes.
 */
const openUnpublishDialog = async (page: Page) => {
  const dialog = new ConfirmDialog(page);
  await new EditViewPage(page).openDocumentAction('Unpublish');
  await expect(dialog.root).toBeVisible();
  await expect(dialog.option('Unpublish and keep last draft')).toBeChecked();
  await expect(dialog.option('Unpublish and replace last draft')).toBeVisible();
  return dialog;
};

/** One request, unpublished, and the saved draft kept (the dialog's default choice). */
const expectUnpublishedOnce = async (page: Page, requests: Request[], response: Response) => {
  const entry = new EditViewPage(page);
  const notifications = new Notifications(page);

  await expect(new ConfirmDialog(page).root).toBeHidden();
  await expect(notifications.get('Unpublished document')).toBeVisible();
  expect(response.status()).toBe(200);
  expect(requests, 'exactly one unpublish request per confirmation').toHaveLength(1);
  await expect(notifications.error('Entity not found')).toHaveCount(0);
  await expect(entry.tab('Published')).toBeDisabled();

  await page.reload();
  await entry.waitFor(DRAFT_TITLE);
  await expect(entry.tab('Published')).toBeDisabled();
  await expect(entry.textField('title')).toHaveValue(DRAFT_TITLE);
};

test.describe('Unpublish confirmation sends only one request', () => {
  let documentId: string;

  test.beforeEach(async ({ page, seeded }) => {
    const entry = new EditViewPage(page);
    const [article] = seeded.entries;
    documentId = article.documentId;

    await page.goto(
      `/admin/content-manager/collection-types/api::article.article/${documentId}?plugins[i18n][locale]=en`
    );
    await entry.waitFor(TITLE);

    // A draft newer than the published version: the entry is `modified`.
    await entry.textField('title').fill(DRAFT_TITLE);
    await entry.saveAndWait();
    await expect(entry.saveButton).toBeDisabled();
    await expect(entry.tab('Published')).toBeEnabled();
    await expect(entry.documentStatus('modified')).toBeVisible();
  });

  test('a single click sends one request', async ({ page }) => {
    const requests = recordUnpublishRequests(page, documentId);
    const dialog = await openUnpublishDialog(page);

    const unpublished = adminResponse(page, 'POST', unpublishPath(documentId));
    await dialog.confirmButton.click();

    await expectUnpublishedOnce(page, requests, await unpublished);
  });

  test('a double click sends one request', async ({ page }) => {
    const requests = recordUnpublishRequests(page, documentId);
    const dialog = await openUnpublishDialog(page);

    const unpublished = adminResponse(page, 'POST', unpublishPath(documentId));
    // Both clicks land before React renders the loading state.
    await dialog.confirmButton.dblclick();

    await expectUnpublishedOnce(page, requests, await unpublished);
  });

  test('a click while the request is pending sends no second request', async ({ page }) => {
    const requests = recordUnpublishRequests(page, documentId);
    const dialog = await openUnpublishDialog(page);

    // The real backend unpublishes, and its response waits until the test releases it.
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => unpublishPath(documentId).test(url.pathname),
      async (route) => {
        const response = await route.fetch();
        await released;
        await route.fulfill({ response });
      }
    );

    const sent = page.waitForRequest(isUnpublishRequest(documentId));
    const unpublished = adminResponse(page, 'POST', unpublishPath(documentId));
    await dialog.confirmButton.click();
    await sent;

    // The dialog stays open, its Confirm button loading, until the response comes.
    await expect(dialog.confirmButton).toBeDisabled();
    // A real pointer click: a forced one doesn't wait for the button to be enabled again.
    await dialog.confirmButton.click({ force: true });
    release();

    await expectUnpublishedOnce(page, requests, await unpublished);
  });
});
