import { BASE_SEED, UPLOADS, expect, test } from '../../fixtures';
import { AssetDetailsDrawer, AssetsPage } from '../../pages';
import { Notifications } from '../../components';

/**
 * Journey 4 — Organize many assets at once.
 *
 * Bulk selection and actions across many assets. Broad and shallow: chains
 * every capability once in a single flow, per the journey's own framing.
 *
 * One note on row clicks, verified in AssetsTable.tsx
 * rather than assumed: "clicking a row anywhere except the file name selects
 * it" is not what the table does. `handleRowClick` opens the details drawer on
 * a plain click — exactly like clicking the name — and only selects when a
 * modifier is held (shift for a range, cmd/ctrl to toggle one). Selecting
 * without a modifier goes through the row's checkbox. Asserted as it behaves.
 *
 * Bulk AI metadata generation is left as a comment, same as in Journey 3: the
 * approach for mocking AI in the e2e harness is still an open question.
 */

test.describe('Media Library - Journey 4: Organize many assets at once', () => {
  test.describe.configure({ timeout: 600_000 });
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ seeded }) => {
    expect(seeded.media).toHaveLength(9);
  });

  test('a user can act on many assets at once', async ({ page }) => {
    const assets = new AssetsPage(page);
    const drawer = new AssetDetailsDrawer(page);
    await assets.goto();
    await assets.switchToTableView();

    await assets.uploadWithFilePicker([UPLOADS.image, UPLOADS.image1, UPLOADS.image2]);
    await assets.uploadProgress.complete();

    /**
     * Wait until two consecutive reads of the row list agree.
     *
     * `dragItemToFolder` measures the source and target `boundingBox()`
     * before it moves the pointer, so a refetch landing mid-drag (the
     * reload after a folder creation triggers one) leaves it dropping on
     * stale coordinates and the move never fires. Settling the list first
     * is what makes the pointer drag reproducible.
     */
    const waitForListSettled = async () => {
      let previous: string[] = [];
      await expect
        .poll(
          async () => {
            const current = await assets.tableRowNames();
            const stable = previous.length > 0 && current.join('|') === previous.join('|');
            previous = current;
            return stable;
          },
          { timeout: 15_000, intervals: [250, 250, 500] }
        )
        .toBe(true);
    };

    await test.step('I multi-select assets', async () => {
      // A plain row click opens the drawer — it does not select. See the
      // file header.
      await assets.openAsset('test-image.jpg');
      await expect(drawer.root).toBeVisible();
      await drawer.close();
      await expect(assets.bulkActionsBar).not.toBeVisible();

      // shift+click on a row selects a range. Asserted against the size of
      // the range itself, derived from the rendered row order: a bare
      // "more than one selected" would pass just as well if shift merely
      // toggled the second row, which is the behaviour this step exists to
      // tell apart.
      // Sort before reasoning about row order. The default is by most recent update, so
      // three files uploaded in one batch land in whatever order their uploads finished —
      // which is not stable between runs.
      await assets.sortBy('A to Z');

      const rowNames = await assets.tableRowNames();
      expect(rowNames.length).toBeGreaterThan(2);
      const firstRow = rowNames[0];
      const lastRow = rowNames[rowNames.length - 1];

      // Anchoring on the first and last rendered rows makes the range the whole list, so
      // the assertion holds wherever the uploaded files happen to sort.
      await assets.select(firstRow);
      await expect(assets.bulkActionsBar).toContainText('1 item selected');

      await assets.row(lastRow).click({ modifiers: ['Shift'] });
      await expect.poll(() => assets.selectedCount(), { timeout: 10_000 }).toBe(rowNames.length);

      // cmd/ctrl+click toggles one at a time — the row that closed the range comes back
      // off, and nothing else changes.
      await assets.row(lastRow).click({ modifiers: ['ControlOrMeta'] });
      await expect
        .poll(() => assets.selectedCount(), { timeout: 10_000 })
        .toBe(rowNames.length - 1);

      // The bar carries a close button (a Cross icon labelled "Clear
      // selection"); it clears the selection and the bar goes away.
      await assets.bulkAction('Clear selection').click();
      await expect(assets.bulkActionsBar).not.toBeVisible();
    });

    await test.step('I select every asset from the table header', async () => {
      // Unambiguous despite the bulk bar also offering "Select all": the
      // header control is a checkbox, the bar's is a text button.
      const allRows = await assets.tableRowNames();
      await assets.selectAllCheckbox.click();
      await expect(assets.bulkActionsBar).toBeVisible();
      // Exact, so this also checks "Select all" really takes everything on screen.
      await expect.poll(() => assets.selectedCount(), { timeout: 10_000 }).toBe(allRows.length);

      // Clicking it again clears the whole selection.
      await assets.selectAllCheckbox.click();
      await expect(assets.bulkActionsBar).not.toBeVisible();
    });

    await test.step('I bulk move assets', async () => {
      await assets.createFolder('Bulk destination');
      await assets.goto();
      await assets.switchToTableView();

      await assets.select('test-image.jpg');
      await assets.select('test-image-1.jpg');
      await assets.bulkMoveSelectionTo('Bulk destination');

      await expect(assets.row('test-image.jpg')).not.toBeVisible();
      await assets.openFolder('Bulk destination');
      await expect(assets.row('test-image.jpg')).toBeVisible();
      await expect(assets.row('test-image-1.jpg')).toBeVisible();
      await assets.homeTreeRow.click();
    });

    await test.step('I drag and drop assets within the current view (shallow)', async () => {
      await assets.createFolder('Shallow destination');
      await assets.goto();
      await assets.switchToTableView();

      await expect(assets.row('test-image-2.jpg')).toBeVisible();
      await expect(assets.row('Shallow destination')).toBeVisible();
      await waitForListSettled();

      await assets.dragItemToFolder('test-image-2.jpg', 'Shallow destination');
      await expect(assets.moveSuccessNotification).toBeVisible();

      await assets.openFolder('Shallow destination');
      await expect(assets.row('test-image-2.jpg')).toBeVisible();
      await assets.homeTreeRow.click();
    });

    await test.step('I drag and drop assets onto the folder tree (deep)', async () => {
      await assets.createFolder('Deep destination');
      await assets.goto();
      await assets.switchToTableView();

      await assets.openFolder('Shallow destination');
      await expect(assets.row('test-image-2.jpg')).toBeVisible();
      await expect(assets.treeFolder('Deep destination')).toBeVisible();
      await waitForListSettled();

      await assets.dragItemToTreeFolder('test-image-2.jpg', 'Deep destination');
      await expect(new Notifications(page).get(/been moved .* to Deep destination/)).toBeVisible();

      await assets.homeTreeRow.click();
      await assets.openFolder('Deep destination');
      await expect(assets.row('test-image-2.jpg')).toBeVisible();
      await assets.homeTreeRow.click();
    });

    // I bulk-generate AI metadata
    // Open question (AI mock-testing approach) — nothing to assert yet.

    await test.step('I bulk delete assets', async () => {
      await assets.openFolder('Bulk destination');

      await assets.select('test-image.jpg');
      await assets.select('test-image-1.jpg');
      await expect(assets.bulkActionsBar).toContainText('2 items selected');

      await assets.bulkDeleteSelection();

      await expect(assets.row('test-image.jpg')).not.toBeVisible();
      await expect(assets.row('test-image-1.jpg')).not.toBeVisible();
    });
  });
});
