/**
 * The other history tests moved to tests-next/ui/tests/content-manager/history.ui-test.ts. These
 * stay: they save in the Content-Type Builder (rename a field, add a relation to the single type)
 * and wait for the server to restart. The Content-Type Builder migration will move them.
 */
import { Page } from '@playwright/test';
import { test, expect } from '../../../fixtures';
import {
  clickAndWait,
  confirmRenameMigration,
  describeOnCondition,
  findAndClose,
  locateFirstAfter,
} from '../../../utils/shared';
import { resetFiles } from '../../../utils/file-reset';
import { waitForRestart } from '../../../utils/restart';
import { sharedSetup } from '../../../utils/setup';

const edition = process.env.STRAPI_DISABLE_EE === 'true' ? 'CE' : 'EE';

const AUTHOR_CREATE_URL =
  /\/admin\/content-manager\/collection-types\/api::author.author\/create(\?.*)?/;
const AUTHOR_EDIT_URL =
  /\/admin\/content-manager\/collection-types\/api::author.author\/(?!create)[^/]/;
const ARTICLE_CREATE_URL =
  /\/admin\/content-manager\/collection-types\/api::article.article\/create(\?.*)?/;
const ARTICLE_EDIT_URL =
  /\/admin\/content-manager\/collection-types\/api::article.article\/[^/]+(\?.*)?/;
const ARTICLE_HISTORY_URL =
  /\/admin\/content-manager\/collection-types\/api::article.article\/[^/]+\/history(\?.*)?/;
const HOMEPAGE_EDIT_URL = /\/admin\/content-manager\/single-types\/api::homepage.homepage(\?.*)?/;
const HOMEPAGE_HISTORY_URL =
  /\/admin\/content-manager\/single-types\/api::homepage.homepage\/history(\?.*)?/;

const goToHistoryPage = async (page: Page) => {
  const moreActionsButton = page.getByRole('button', { name: /more actions/i });
  await expect(moreActionsButton).toBeEnabled();
  await moreActionsButton.click();
  const historyButton = page.getByRole('menuitem', { name: /content history/i });

  await expect(historyButton).toBeVisible();
  await clickAndWait(page, historyButton);
};

const ARTICLE_CTB_URL =
  /\/admin\/plugins\/content-type-builder\/content-types\/api::article\.article/;
const HOMEPAGE_CTB_URL =
  /\/admin\/plugins\/content-type-builder\/content-types\/api::homepage\.homepage/;

/**
 * CTB restores the last visited type on open. Open the plugin, then click the type under the
 * correct sidebar section so we do not hit the Content Manager link with the same name.
 */
const goToContentTypeInBuilder = async (
  page: Page,
  section: 'Collection Types' | 'Single Types',
  contentTypeLinkName: string,
  contentTypeUrl: RegExp
) => {
  await clickAndWait(page, page.locator('role=link[name^="Content-Type Builder"]').last());
  await page.waitForURL(/\/plugins\/content-type-builder/);
  const contentTypeLink = await locateFirstAfter(page, section, contentTypeLinkName);
  await clickAndWait(page, contentTypeLink);
  await page.waitForURL(contentTypeUrl);
};

describeOnCondition(edition === 'EE')('History', () => {
  test.beforeEach(async ({ page }) => {
    await sharedSetup('history-spec', page, {
      login: true,
      resetFiles: true,
      importData: 'with-admin',
      resetAlways: true, // NOTE: this makes tests extremely slow, but it's necessary to ensure isolation between tests
    });
  });

  test.afterAll(async () => {
    await resetFiles();
  });

  test.describe('Collection Type', () => {
    test('A user should be able to rename (delete + create) a field in the content-type builder and see the changes as "unknown fields" in concerned history versions', async ({
      page,
    }) => {
      /**
       * Create an initial entry to also create an initial version
       */
      await clickAndWait(page, page.getByRole('link', { name: 'Content Manager' }));
      await clickAndWait(page, page.getByRole('link', { name: /Create new entry/, exact: true }));
      await page.waitForURL(ARTICLE_CREATE_URL);
      await page.getByRole('textbox', { name: 'title' }).fill('Being from Kansas');
      await page
        .getByRole('textbox', {
          name: 'slug',
        })
        .fill('being-from-kansas');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.waitForURL(ARTICLE_EDIT_URL);

      /**
       * Rename field in content-type builder
       */
      await goToContentTypeInBuilder(page, 'Collection Types', 'Article', ARTICLE_CTB_URL);
      await page.getByRole('button', { name: 'Edit title' }).first().click();
      await page.getByRole('textbox', { name: 'name' }).fill('titleRename');
      await page.getByRole('button', { name: 'Finish' }).click();
      await page.getByRole('button', { name: 'Save' }).click();
      // Decline data-preserving rename so history still sees delete+create (unknown fields).
      await confirmRenameMigration(page, { preserve: false });
      await waitForRestart(page);
      await expect(page.getByLabel('titleRename')).toBeVisible();

      /**
       * Update the existing entry to create another version
       */
      await page.goto('/admin');
      await clickAndWait(page, page.getByRole('link', { name: 'Content Manager' }));
      await clickAndWait(page, page.getByRole('link', { name: 'Article' }));
      await page.getByRole('gridcell', { name: 'being-from-kansas' }).click();
      await page.waitForURL(ARTICLE_EDIT_URL);
      await page.getByRole('textbox', { name: 'titleRename' }).fill('Being from Kansas City');
      await page.getByRole('button', { name: 'Save' }).click();
      await findAndClose(page, 'Saved Document');

      /**
       * Go to the history page
       */
      await goToHistoryPage(page);
      await page.waitForURL(ARTICLE_HISTORY_URL);
      const versionCards = await page.getByRole('listitem', { name: 'Version card' });
      await expect(versionCards).toHaveCount(2);

      const previousVersion = versionCards.nth(1);
      await previousVersion.click();

      // Assert the unknown field is present
      await expect(page.getByText('Unknown fields')).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'title' })).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'title' })).toHaveValue('Being from Kansas');
      // Assert the new field is present
      await expect(page.getByText('titleRename')).toBeVisible();
      page.getByRole('status').getByText('New field');
    });
  });

  test.describe('Single Type', () => {
    test('A user should see the relations and whether some are missing', async ({ page }) => {
      // Create relation in Content-Type Builder
      await goToContentTypeInBuilder(page, 'Single Types', 'Homepage', HOMEPAGE_CTB_URL);
      await page.getByRole('button', { name: /add another field to this single type/i }).click();
      await page.getByRole('button', { name: /relation/i }).click();
      await page.getByLabel('Basic settings').getByRole('button').nth(1).click();
      await page.getByRole('button', { name: /article/i }).click();
      await page.getByRole('menuitem', { name: /author/i }).click();
      await page.getByRole('button', { name: 'Finish' }).click();
      await page.getByRole('button', { name: 'Save' }).click();
      await waitForRestart(page);
      await expect(page.getByLabel('authors')).toBeVisible();

      // Create new author
      await clickAndWait(page, page.getByRole('link', { name: 'Content Manager' }));
      await clickAndWait(page, page.getByRole('link', { name: 'Author' }).first());
      await clickAndWait(page, page.getByRole('link', { name: /Create new entry/, exact: true }));
      await page.waitForURL(AUTHOR_CREATE_URL);
      await page.getByRole('textbox', { name: 'name' }).fill('Will Kitman');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.waitForURL(AUTHOR_EDIT_URL);

      // Add author to homepage
      await clickAndWait(page, page.getByRole('link', { name: 'Homepage' }));
      await page.waitForURL(HOMEPAGE_EDIT_URL);
      await page.getByRole('combobox', { name: 'Authors' }).click();
      await page.getByText('Will Kitman').click();
      await page.getByRole('combobox', { name: 'Authors' }).click();
      await page.getByText('Coach Beard').click();
      await page.getByRole('button', { name: 'Save' }).click();
      await findAndClose(page, 'Saved Document');

      // Delete one of the authors, leaving only Coach Beard
      // Open the relation modal
      await clickAndWait(page, page.getByRole('button', { name: 'Will Kitman' }));
      await expect(page.getByRole('button', { name: 'Go to entry' })).toBeVisible();
      // Click to go to the related document
      await clickAndWait(page, page.getByRole('button', { name: 'Go to entry' }));
      await page.getByRole('button', { name: /more actions/i }).click();
      await page.getByRole('menuitem', { name: /delete entry/i }).click();
      await page.getByRole('button', { name: /confirm/i }).click();

      // Go to the history page
      await clickAndWait(page, page.getByRole('link', { name: 'Homepage' }));
      await page.waitForURL(HOMEPAGE_EDIT_URL);
      await page.getByRole('button', { name: /more actions/i }).click();
      await clickAndWait(page, page.getByRole('menuitem', { name: /content history/i }));
      await page.waitForURL(HOMEPAGE_HISTORY_URL);

      // Assert that the unknown relation alert is displayed
      await expect(page.getByRole('link', { name: 'Coach Beard' })).toBeVisible();
      await expect(page.getByText('Will Kitman')).not.toBeVisible();
      await expect(page.getByText(/missing relation/i)).toBeVisible();
    });

    test('A user should be able to rename (delete + create) a field in the content-type builder and see the changes as "unknown fields" in concerned history versions', async ({
      page,
    }) => {
      /**
       * Create an initial entry to also create an initial version
       */
      await clickAndWait(page, page.getByRole('link', { name: 'Content Manager' }));
      await clickAndWait(page, page.getByRole('link', { name: 'Homepage' }));
      await page.getByRole('textbox', { name: 'title' }).fill('Welcome to AFC Richmond');
      await page.getByRole('button', { name: 'Save' }).click();
      await findAndClose(page, 'Saved Document');

      /**
       * Rename field in content-type builder
       */
      await goToContentTypeInBuilder(page, 'Single Types', 'Homepage', HOMEPAGE_CTB_URL);
      await page.getByRole('button', { name: 'Edit title' }).first().click();
      await page.getByRole('textbox', { name: 'name' }).fill('titleRename');
      await page.getByRole('button', { name: 'Finish' }).click();
      await page.getByRole('button', { name: 'Save' }).click();
      // Decline data-preserving rename so history still sees delete+create (unknown fields).
      await confirmRenameMigration(page, { preserve: false });
      await waitForRestart(page);
      await expect(page.getByLabel('titleRename')).toBeVisible();

      /**
       * Update the existing entry to create another version
       */
      await page.goto('/admin');
      await clickAndWait(page, page.getByRole('link', { name: 'Content Manager' }));
      await clickAndWait(page, page.getByRole('link', { name: 'Homepage' }));
      await page.getByRole('textbox', { name: 'titleRename' }).fill('Welcome to AFC Richmond!');
      await page.getByRole('button', { name: 'Save' }).click();
      await findAndClose(page, 'Saved Document');

      /**
       * Go to the history page
       */
      await goToHistoryPage(page);
      await page.waitForURL(HOMEPAGE_HISTORY_URL);
      const versionCards = await page.getByRole('listitem', { name: 'Version card' });
      await expect(versionCards).toHaveCount(2);

      const previousVersion = versionCards.nth(1);
      await previousVersion.click();

      // Assert the unknown field is present
      await expect(page.getByText('Unknown fields')).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'title' })).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'title' })).toHaveValue(
        'Welcome to AFC Richmond'
      );
      // Assert the new field is present
      await expect(page.getByText('titleRename')).toBeVisible();
      page.getByRole('status').getByText('New field');
    });
  });
});
