import { BASE_SEED, UPLOADS, expect, test } from '../../fixtures';
import { AssetDetailsDrawer, AssetsPage } from '../../pages';
import { Notifications } from '../../components';

/**
 * Journey 3 — Edit & refine an asset.
 *
 * Broad and shallow: one test chains every edit action a user performs on a
 * single asset, in the order they would perform them. The narrow per-feature
 * assertions live in their own specs (asset-details.ui-test.ts,
 * asset-crop.ui-test.ts) — this spec exists to prove the chain holds together.
 *
 * The journey runs against `ted_lasso_profile.jpeg`, from the base seed,
 * rather than uploading a fixture: the `test-image*.jpg` files of `UPLOADS`
 * are 1x1 PNGs carrying a .jpg extension. They are fine as an upload or
 * replace payload, but there is nothing to crop in a 1x1 image and no room
 * for a focal point at (10, 12).
 *
 * "I generate AI metadata" is left as a comment: the mock-testing approach
 * for AI in the e2e harness is still an open question, and there is nothing
 * to assert without inventing a mocking strategy that isn't this spec's call
 * to make.
 */

const ASSET = 'ted_lasso_profile.jpeg';
const RENAMED = 'journey3_refined.jpeg';
const ALT_TEXT = 'Head coach Ted Lasso';
const CAPTION = 'Shot during pre-season';

test.describe('Media Library - Journey 3: Edit & refine an asset', () => {
  test.describe.configure({ timeout: 600_000 });
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });
  // "Copy link" writes to the clipboard, as the legacy projects allowed (WebKit: read only).
  test.use({
    permissions: async ({ browserName }, use) =>
      use(browserName === 'chromium' ? ['clipboard-read', 'clipboard-write'] : ['clipboard-read']),
  });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media.map(({ name }) => name)).toContain(ASSET);
  });

  test('a user can edit and refine an asset', async ({ page, browserName }) => {
    const assets = new AssetsPage(page);
    const drawer = new AssetDetailsDrawer(page);
    await assets.goto();

    await test.step("I open an asset's details drawer", async () => {
      // Works from grid view…
      await assets.switchToGridView();
      await assets.openAsset(ASSET);
      await expect(drawer.root).toBeVisible();
      await drawer.close();
      await expect(drawer.root).not.toBeVisible();

      // …and from table view.
      await assets.switchToTableView();
      await assets.openAsset(ASSET);
      await expect(drawer.root).toBeVisible();

      // I see read-only file info. Note there is no URL row in the drawer —
      // the asset URL is exposed through the "Copy link" footer action
      // asserted further down, not as a File info field.
      await expect(drawer.heading('File info')).toBeVisible();
      for (const label of [
        'Size',
        'Dimensions',
        'Extension',
        'Asset ID',
        'Creation date',
        'Last updated',
      ]) {
        await expect.poll(() => drawer.detail(label), { message: label }).toMatch(/\S/);
      }
      await expect.poll(() => drawer.detail('Dimensions')).toMatch(/\d+\s*[x×]\s*\d+/);
    });

    await test.step('I edit metadata', async () => {
      // Save is disabled until the form is dirty.
      await expect(drawer.saveButton).toBeDisabled();

      await drawer.fill('File name', RENAMED);
      await drawer.fill('Alternative text', ALT_TEXT);
      await drawer.fill('Caption', CAPTION);
      await expect(drawer.saveButton).toBeEnabled();

      await drawer.save();

      // Metadata save reports in-drawer (`useDrawerNotify`), not through the
      // global notifications — unlike delete further down, which fires a
      // real `toggleNotification`.
      await expect(drawer.toast(/File updated/i)).toBeVisible({ timeout: 10_000 });

      // Changes persist after closing and reopening the drawer.
      await drawer.close();
      await expect(drawer.root).not.toBeVisible();

      await assets.openAsset(RENAMED);
      await expect(drawer.root).toBeVisible();
      await expect(drawer.textField('File name')).toHaveValue(RENAMED);
      await expect(drawer.textField('Alternative text')).toHaveValue(ALT_TEXT);
      await expect(drawer.textField('Caption')).toHaveValue(CAPTION);
    });

    // Addressed by its alt text rather than by position: the preview renders
    // `alt={alternativeText || asset.name}`, so this also proves the alt text saved above
    // reached the preview.
    const previewImage = drawer.preview(ALT_TEXT);

    await test.step('I crop an image — Apply overwrites the original', async () => {
      // The crop action is only offered for image assets (the non-image case
      // is asserted in the PDF step below).
      await expect(drawer.cropButton).toBeVisible();

      const srcBeforeCrop = await previewImage.getAttribute('src');
      expect(srcBeforeCrop).toBeTruthy();

      await drawer.openCropEditor();
      await drawer.applyCrop();
      await expect(drawer.toast(/File updated/i)).toBeVisible({ timeout: 10_000 });

      // The preview updates rather than serving a stale cached file: the
      // cache-busting `?v=<updatedAt>` query on the preview URL changes.
      await expect(previewImage).not.toHaveAttribute('src', srcBeforeCrop!);
      await expect(previewImage).toHaveAttribute('src', /[?&]v=\d+/);
    });

    await test.step('I rotate an image', async () => {
      const readWidth = () => drawer.cropNumber('Width (px)');
      const readHeight = () => drawer.cropNumber('Height (px)');

      const before = await drawer.dimensions();
      expect(before.width).not.toBe(before.height);

      // Rotating remaps the focal point, and nothing re-seeds it once the image
      // loads, so the control must stay disabled until then. Hold the editor's
      // image request (the only one carrying `updatedAt=`) to observe it. Apply
      // just changed `updatedAt`, so this page has not loaded that URL yet and
      // the browser has to request it.
      let didHoldImage = false;
      let releaseImage!: () => void;
      const imageHeld = new Promise<void>((resolve) => {
        releaseImage = resolve;
      });
      await page.route(/[?&]updatedAt=\d+/, async (route) => {
        didHoldImage = true;
        await imageHeld;
        await route.continue();
      });

      try {
        await drawer.openCropEditor();
        await expect
          .poll(() => didHoldImage, {
            message: 'the crop editor image request was not intercepted',
          })
          .toBe(true);
        await expect(drawer.rotateRightButton).toBeDisabled();
      } finally {
        releaseImage();
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }

      await expect(drawer.rotateRightButton).toBeEnabled({ timeout: 15_000 });
      await expect.poll(readWidth).toBe(before.width);
      await expect.poll(readHeight).toBe(before.height);

      // A typed value pins the design system's field to its own text, so the
      // size fields remount on rotation to show the turned crop.
      const typedWidth = Math.round(before.width / 2);
      const widthField = drawer.cropField('Width (px)');
      await widthField.fill(String(typedWidth));
      await widthField.blur();
      await expect.poll(readWidth).toBe(typedWidth);

      await drawer.rotateRightButton.click();

      await expect.poll(readWidth).toBe(before.height);
      await expect.poll(readHeight).toBe(typedWidth);

      // A quarter turn takes the image out of flow, and an in-flow spacer sizes
      // the crop area instead. Each value is how many pixels it is off by, so
      // a failure shows where the layout broke.
      const measureLayout = async () => {
        const layout = await drawer.cropLayout();
        if (!layout) {
          return null;
        }
        const { image, area, editor } = layout;

        const off = (delta: number) => Math.max(0, Math.round(Math.abs(delta)) - 1);

        return {
          imageAspect: off(image.height - (image.width * before.width) / before.height),
          imageOutsideArea: Math.max(
            off(image.x - area.x),
            off(image.y - area.y),
            off(image.width - area.width),
            off(image.height - area.height)
          ),
          areaOutsideEditor: Math.max(
            off(Math.min(0, area.x - editor.x)),
            off(Math.min(0, area.y - editor.y)),
            off(Math.min(0, editor.x + editor.width - (area.x + area.width))),
            off(Math.min(0, editor.y + editor.height - (area.y + area.height)))
          ),
        };
      };
      const fitsLayout = { imageAspect: 0, imageOutsideArea: 0, areaOutsideEditor: 0 };

      // Here the crop area is limited by the editor's height…
      await expect.poll(measureLayout).toEqual(fitsLayout);

      // …and on a narrow screen by its width.
      const viewport = page.viewportSize();
      await page.setViewportSize({ width: 768, height: 1024 });
      try {
        await expect.poll(measureLayout).toEqual(fitsLayout);
      } finally {
        if (viewport) {
          await page.setViewportSize(viewport);
        }
      }

      await drawer.applyCrop();
      await expect(drawer.toast(/File updated/i)).toBeVisible({ timeout: 10_000 });

      await expect
        .poll(() => drawer.dimensions(), { timeout: 10_000 })
        .toEqual({ width: before.height, height: typedWidth });

      // Reopened, the editor starts from the saved file: the turn was baked in,
      // not kept as a pending rotation.
      await drawer.openCropEditor();
      await expect(drawer.rotateRightButton).toBeEnabled({ timeout: 15_000 });
      await expect.poll(readWidth).toBe(before.height);
      await expect.poll(readHeight).toBe(typedWidth);
      await drawer.closeCropEditor();
    });

    /** How many table rows are currently listed under the journey's asset name. */
    const rowsNamedAsset = async () =>
      (await assets.tableRowNames()).filter((name) => name === RENAMED).length;

    await test.step('I crop an image — Save as copy creates a new asset', async () => {
      const namesBefore = await assets.tableRowNames();
      expect(await rowsNamedAsset()).toBe(1);

      await drawer.openCropEditor();
      await drawer.saveCropAsCopy();
      await expect(drawer.toast(/Copy created/i)).toBeVisible({ timeout: 10_000 });

      // Folder count +1.
      await expect
        .poll(async () => (await assets.tableRowNames()).length, { timeout: 15_000 })
        .toBe(namesBefore.length + 1);

      // The copy is uploaded with `name: asset.name` (see
      // handleCropSaveAsCopy in AssetDetailsDrawer.tsx), so it lands under
      // the *exact same* name as the original: the "default-name convention
      // TBC with design" flagged in the journey plan currently resolves to no rename
      // at all, and the two rows are indistinguishable by name in the list.
      // Hence a count of rows carrying the name, rather than a lookup of a
      // distinct copy name. The original is untouched — still one of them.
      expect(await rowsNamedAsset()).toBe(2);
    });

    await test.step('I set a focal point', async () => {
      await drawer.openCropEditor();

      // DS `NumberInput` renders a text input (its own unit tests assert a
      // string value), so it carries role `textbox`, not `spinbutton`.
      const focalX = drawer.cropField('Focal point X (px)');
      const focalY = drawer.cropField('Focal point Y (px)');

      // The pixel fields are a view over a focal point stored as a
      // *whole-percent* pair — `setFocalPx` does `Math.round(pct)`
      // (AssetCropEditor.tsx). On this asset (5616px wide) one percent is
      // ~56px, so any pixel value that isn't on a percent boundary snaps
      // away and a literal 10px round-trips back as 0. Derive the targets
      // from the fields' own `max` (the crop dimensions) at 25%/40% so the
      // round-trip is exact, and keep the two axes distinct so a swapped
      // axis would still fail.
      // Polled: the fields start at 0 and take the crop size once the image loads.
      const readMax = async (field: typeof focalX) => Number(await field.getAttribute('max'));
      await expect.poll(() => readMax(focalX)).toBeGreaterThan(0);
      await expect.poll(() => readMax(focalY)).toBeGreaterThan(0);
      const cropWidth = await readMax(focalX);
      const cropHeight = await readMax(focalY);

      const targetX = String(Math.round(cropWidth * 0.25));
      const targetY = String(Math.round(cropHeight * 0.4));

      await focalX.fill(targetX);
      await focalX.blur();
      await focalY.fill(targetY);
      await focalY.blur();

      await drawer.applyCrop();
      await expect(drawer.toast(/File updated/i)).toBeVisible({ timeout: 10_000 });

      // It persists after Save.
      await drawer.openCropEditor();
      await expect
        .poll(() => drawer.cropNumber('Focal point X (px)'), { timeout: 10_000 })
        .toBe(Number(targetX));
      await expect
        .poll(() => drawer.cropNumber('Focal point Y (px)'), { timeout: 10_000 })
        .toBe(Number(targetY));
      await drawer.closeCropEditor();
    });

    await test.step('I replace the file', async () => {
      await drawer.replace(UPLOADS.image2);

      // In-drawer success toast, drawer stays open.
      await expect(drawer.toast(/File replaced/i)).toBeVisible({ timeout: 10_000 });
      await expect(drawer.root).toBeVisible();

      // Metadata is kept and the asset stays in its folder (the root here).
      await expect(drawer.textField('Alternative text')).toHaveValue(ALT_TEXT);
      await expect(drawer.textField('Caption')).toHaveValue(CAPTION);
      await expect(drawer.location).toContainText(/Media Library|Home/);

      // The new file is served, not the old one: the 1x1 replacement resets
      // the reported dimensions.
      await expect.poll(() => drawer.detail('Dimensions')).toMatch(/\b1\s*[x×]\s*1\b/);
    });

    // I generate AI metadata
    // Open question (AI mock-testing approach in the e2e harness) — nothing
    // to assert yet, see the file header.

    await test.step('I use the footer actions', async () => {
      // Download builds an <a download> from a blob URL and clicks it, so the browser
      // reports a real download and the file lands under the asset's own name.
      const downloadPromise = page.waitForEvent('download');
      await drawer.downloadButton.click();
      expect((await downloadPromise).suggestedFilename()).toBe(RENAMED);

      await drawer.copyLinkButton.click();
      await expect(drawer.toast(/Link copied/i)).toBeVisible();

      // What actually reached the clipboard, not just that the handler ran. Reading it
      // back works in Chromium only — the toast above is the assertion everywhere else.
      if (browserName === 'chromium') {
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        expect(copied).toMatch(/^https?:\/\/.+\/uploads\/.+/);
      }
    });

    await test.step('I delete the asset', async () => {
      await drawer.delete();

      await expect(drawer.root).not.toBeVisible({ timeout: 10_000 });
      await expect(new Notifications(page).get(/been deleted/)).toBeVisible();

      // The asset is removed from the list. Counted, not matched by name: the
      // "Save as copy" duplicate carries the identical name and stays behind,
      // so 2 rows become 1 rather than 0.
      await expect.poll(rowsNamedAsset, { timeout: 15_000 }).toBe(1);
    });

    await test.step('I preview a PDF', async () => {
      await assets.uploadWithFilePicker(UPLOADS.pdf);
      await assets.uploadProgress.complete();

      await assets.switchToTableView();
      await assets.openAsset('test-document.pdf');
      await expect(drawer.root).toBeVisible();

      // Inline iframe preview, titled with the asset name.
      await expect(drawer.framePreview('test-document.pdf')).toBeVisible();

      // …and no crop action, since this is not an image.
      await expect(drawer.cropButton).toHaveCount(0);
    });
  });
});
