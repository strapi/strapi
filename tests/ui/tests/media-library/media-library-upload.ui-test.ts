import type { APIRequestContext, Page } from '@playwright/test';

import { BASE_SEED, UPLOADS, accessToken, expect, test } from '../../fixtures';
import { AssetsPage } from '../../pages';
import { Navigation } from '../../components';

/**
 * Journey 1 — Upload my assets.
 *
 * A content manager fills a library through every upload path. Broad and
 * shallow: chains every capability once in a single flow rather than isolating
 * each one, per the journey's own framing.
 */

// The fixture is a 1x1 PNG (despite its .jpg name).
const FIXTURE_WIDTH = 1;
const FIXTURE_HEIGHT = 1;

// Every upload path funnels through the plugin's upload endpoints.
const UPLOAD_ROUTE = '**/upload/**';

/**
 * The app fetches import URLs server-side and refuses loopback and private addresses to
 * prevent SSRF, so the suite cannot host the file itself. This is one of the repo's own
 * e2e fixtures served over raw.githubusercontent: no third party, and GitHub being
 * reachable is already a precondition for CI running at all.
 *
 * Pinned to a commit rather than `develop` so moving or renaming the fixture cannot
 * break this test retroactively. The imported asset takes its name from this path.
 */
const URL_IMPORT_URL =
  'https://raw.githubusercontent.com/strapi/strapi/0a8a9b40d0642b221c1841ae72295f830352e8ce/tests/e2e/data/uploads/test-image-1.jpg';
const URL_IMPORT_NAME = 'test-image-1.jpg';

/**
 * Every asset carrying `name`, newest first.
 *
 * A list rather than a single hit, and ordered: the imported fixture shares its filename
 * with the one the file-picker step uploads, so "an asset with this name exists" would be
 * true before the import ran. The count moving is what proves the import landed.
 */
const findAssetsNamed = async (request: APIRequestContext, token: string, name: string) => {
  const listed = await request.get(
    `/upload/files?filters[name][$eq]=${encodeURIComponent(name)}&sort=id:desc`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  return ((await listed.json())?.results ?? []) as Record<string, unknown>[];
};

/**
 * How many files the library holds, straight from the API.
 *
 * The table is paginated, so counting rows only ever sees the first page — it
 * cannot tell you whether a 25-file batch actually landed.
 */
const countAssets = async (request: APIRequestContext, token: string) => {
  const listed = await request.get('/upload/files?pageSize=1', {
    headers: { Authorization: `Bearer ${token}` },
  });
  return (await listed.json())?.pagination?.total ?? 0;
};

/**
 * Holds the upload requests (POST) until `release()`: at full speed the tiny fixtures finish
 * before the next click lands, and two steps need files still in flight. `release` lets them
 * through and removes the route.
 */
const holdUploads = async (page: Page) => {
  let open!: () => void;
  const released = new Promise<void>((resolve) => {
    open = resolve;
  });
  await page.route(UPLOAD_ROUTE, async (route) => {
    if (route.request().method() === 'POST') {
      await released;
    }
    // A cancelled upload is often gone by the time it's released; continuing it then throws.
    await route.continue().catch(() => {});
  });
  return async () => {
    open();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  };
};

test.describe('Media Library - Journey 1: Upload my assets', () => {
  test.describe.configure({ timeout: 600_000 });
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test('a content manager can upload assets through every path', async ({
    page,
    storageStates,
  }) => {
    const assets = new AssetsPage(page);
    const progress = assets.uploadProgress;
    const token = accessToken(storageStates.admin);

    await test.step('I land on the Media Library and choose a view', async () => {
      await assets.goto();

      // The three things the journey says are on screen when you land.
      await expect(assets.newButton).toBeVisible();
      await expect(assets.filterMenuTrigger).toBeVisible();
      await expect(assets.homeTreeRow).toBeVisible();

      await assets.switchToGridView();
      await expect(assets.gridViewButton).toBeChecked();

      // the choice persists across reload
      await page.reload();
      await expect(assets.gridViewButton).toBeChecked();

      // and so does the other one — this is the view the rest of the test runs in.
      await assets.switchToTableView();
      await page.reload();
      await expect(assets.gridViewButton).not.toBeChecked();
    });

    await test.step('I upload a single file via the file picker', async () => {
      await assets.uploadWithFilePicker(UPLOADS.image);
      await expect(progress.root).toBeVisible();
      await expect(progress.success).toBeVisible();
      await progress.close();
      await expect(progress.root).not.toBeVisible();

      await expect(assets.row('test-image.jpg')).toBeVisible();
    });

    await test.step('I upload multiple files and track per-file progress across navigation', async () => {
      // Hold the uploads open, otherwise this step proves "the finished dialog
      // survives navigation" rather than the in-flight claim it is here to make:
      // at full speed both files complete before the nav click resolves.
      const release = await holdUploads(page);

      await assets.uploadWithFilePicker([UPLOADS.image1, UPLOADS.image2]);
      await expect(progress.root).toBeVisible();

      // Still working — the success state has not been reached yet.
      await expect(progress.success).toBeHidden();

      // the dialog persists while I navigate elsewhere in the admin.
      // Client-side navigation only: `page.goto()` is a full document load, which
      // tears down the SPA and the in-flight upload state along with it.
      await new Navigation(page).mainLink('Content Manager').click();
      await page.waitForURL('**/admin/content-manager**');

      // The dialog is still there AND still in flight, which is the point.
      await expect(progress.root).toBeVisible();
      await expect(progress.success).toBeHidden();

      await release();
      await expect(progress.success).toBeVisible();
      await expect(progress.text('2 files uploaded successfully')).toBeVisible();

      // progress is reported per file, not as one lump
      await expect(progress.text('test-image-1.jpg')).toBeVisible();
      await expect(progress.text('test-image-2.jpg')).toBeVisible();

      await progress.close();

      // We asserted the dialog from the Content Manager; come back to the library
      // before the remaining upload paths, which need its dropzone and toolbar.
      await assets.goto();
    });

    await test.step('I upload via drag and drop', async () => {
      await assets.uploadWithDragAndDrop(UPLOADS.image);
      await expect(progress.root).toBeVisible();
      await progress.complete();

      // The dialog reporting success is not the same as the file being there.
      await expect(assets.row('test-image.jpg').first()).toBeVisible();
    });

    await test.step('I upload from a URL', async () => {
      // Checked before the upload so an unreachable fixture is reported as what it is.
      // Without this the symptom is the success state never showing, which reads as a
      // broken Media Library rather than a missing file.
      const reachable = await page.request
        .head(URL_IMPORT_URL, { timeout: 15_000 })
        .catch((error: Error) => error);

      if (reachable instanceof Error) {
        throw new Error(
          `Cannot reach the import fixture, so this step cannot run.\n` +
            `  URL:   ${URL_IMPORT_URL}\n` +
            `  Error: ${reachable.message}\n` +
            `This step needs raw.githubusercontent.com. Nothing is wrong with the Media Library.`
        );
      }

      expect(
        reachable.status(),
        `The import fixture returned ${reachable.status()} instead of 200.\n` +
          `  URL: ${URL_IMPORT_URL}\n` +
          `A 404 means the fixture moved or the pinned commit is gone — update the URL. ` +
          `Anything else is GitHub being unavailable, not a Media Library failure.`
      ).toBe(200);

      const before = await findAssetsNamed(page.request, token, URL_IMPORT_NAME);

      await assets.uploadFromUrl(URL_IMPORT_URL);
      await expect(progress.root).toBeVisible();
      await progress.complete();

      await expect(assets.row(URL_IMPORT_NAME).first()).toBeVisible();

      // The dialog reporting success is not the same as the fetch having landed, and the
      // filename already exists here — so the count is what carries the assertion.
      const after = await findAssetsNamed(page.request, token, URL_IMPORT_NAME);
      expect(
        after,
        `The dialog reported success but no new "${URL_IMPORT_NAME}" reached the library ` +
          `(${before.length} before, ${after.length} after). The fixture was reachable from ` +
          `the test runner, so the server-side fetch is what failed — check the app logs for ` +
          `a file:error event.`
      ).toHaveLength(before.length + 1);

      // Dimensions rather than bytes: the pipeline re-encodes images, while anything the
      // network substitutes for the real file (an error page, a redirect) has none.
      const [imported] = after;
      // `image/jpeg` from the response's declared type, not the fixture's actual PNG bytes.
      expect(imported?.mime).toBe('image/jpeg');
      expect([imported?.width, imported?.height]).toEqual([FIXTURE_WIDTH, FIXTURE_HEIGHT]);
    });

    await test.step('I cancel and retry an upload', async () => {
      // Hold the uploads open so files are genuinely in flight when Cancel lands:
      // at full speed the batch finishes first and there is nothing to cancel.
      const release = await holdUploads(page);

      await assets.uploadWithFilePicker(Array(5).fill(UPLOADS.image));
      await expect(progress.root).toBeVisible();

      await progress.cancelAll();
      // 'Uploads canceled' is the shipped copy (translations/en.json), not the
      // component's `defaultMessage`.
      await expect(progress.text('Uploads canceled')).toBeVisible();

      await release();

      await progress.retry();
      await progress.complete();
    });

    await test.step('I am stopped from uploading unsupported types', async () => {
      // valid files in the same batch still upload
      await assets.uploadWithFilePicker([UPLOADS.blocked, UPLOADS.image]);
      await expect(progress.root).toBeVisible();
      await expect(progress.text('1 uploaded, 1 failed')).toBeVisible();

      // The count alone does not tell the user why the file was refused.
      await expect(progress.text('blocked-file.exe', { exact: true })).toBeVisible();
      await expect(
        progress.text(/not allowed|not supported/i).filter({ hasNotText: 'blocked-file.exe:' })
      ).toBeVisible();
      // Screen readers hear the file name with the cause.
      await expect(
        progress.text(/^blocked-file\.exe: .*(not allowed|not supported)/i)
      ).toBeAttached();

      await progress.close();

      // "valid files in the same batch still upload" — check it landed, rather
      // than inferring it from the counter.
      await expect(assets.row('test-image.jpg').first()).toBeVisible();
    });

    await test.step('I bulk upload many files', async () => {
      // uploading > 20 files completes with no server crash
      const beforeBatch = await countAssets(page.request, token);

      const uploaded = assets.uploadResponses(25);
      await assets.uploadWithFilePicker(Array(25).fill(UPLOADS.image));
      await expect(progress.root).toBeVisible();
      await uploaded;
      await expect(progress.success).toBeVisible();
      await expect(progress.text('25 files uploaded successfully')).toBeVisible();
      await progress.close();

      // The dialog's count comes from the client. Confirm the server kept them:
      // for a "no crash" step, the assets landing is the part that matters.
      expect(await countAssets(page.request, token)).toBeGreaterThanOrEqual(beforeBatch + 25);
    });

    // I upload files concurrently — backlog
    // Not shipped yet — nothing to assert until concurrency config lands.
  });
});
