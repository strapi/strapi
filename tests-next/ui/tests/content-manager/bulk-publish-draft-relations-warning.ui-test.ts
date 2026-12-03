import type { Page } from '@playwright/test';

import { expect, test, type SeedFixtures } from '../../fixtures';
import { DraftRelationsDialog, EditViewPage, ListViewPage } from '../../pages';

import {
  BIDIRECTIONAL_M2M_LAB_FIELD,
  connectRelationTarget,
  createRelationLab,
  openBulkPublishConfirmation,
  seedRelationTargets,
} from './draft-relations';

/**
 * Creates two `Relation lab` drafts, each pointing to its own seeded target with `field`, and
 * selects both in the list view.
 */
const selectTwoLabsWithTargets = async (
  page: Page,
  seed: SeedFixtures['seed'],
  {
    field,
    publish,
    pairs,
  }: { field: string; publish: boolean; pairs: Array<readonly [string, string]> }
) => {
  const entry = new EditViewPage(page);
  const list = new ListViewPage(page);

  await seedRelationTargets(
    seed,
    pairs.map(([, name]) => ({ name, publish }))
  );

  for (const [title, targetName] of pairs) {
    await createRelationLab(page, title);
    await connectRelationTarget(page, field, targetName, publish ? 'published' : 'draft');
    await entry.saveAndWait();
  }

  await list.open('Relation lab');
  for (const [title] of pairs) {
    await list.rowCheckbox(title).check();
  }
};

test.describe('Bulk publish draft-relations warning', () => {
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('warns when bulk publishing non-i18n relation-lab entries linked to draft-only targets', async ({
    page,
    seed,
  }) => {
    const dialog = new DraftRelationsDialog(page);

    await selectTwoLabsWithTargets(page, seed, {
      field: BIDIRECTIONAL_M2M_LAB_FIELD,
      publish: false,
      pairs: [
        ['Bulk lab one', 'Bulk M2M target one'],
        ['Bulk lab two', 'Bulk M2M target two'],
      ],
    });

    await openBulkPublishConfirmation(page);
    // ICU plural chunks add extra spaces in the DOM text Playwright reads — avoid tight single-space regexes.
    await expect(dialog.root).toContainText(
      'not published yet and might lead to unexpected behavior'
    );
    await expect(dialog.root).toContainText(/2\s+relations\s+out of\s+2\s+entries/i);
    await expect(dialog.publishButton).toBeVisible();

    await dialog.cancelButton.click();
    await expect(dialog.root).toBeHidden();
  });

  test('warns when bulk publishing relation-lab entries with xToOne draft-only targets only', async ({
    page,
    seed,
  }) => {
    const dialog = new DraftRelationsDialog(page);

    await selectTwoLabsWithTargets(page, seed, {
      field: 'manyToOne',
      publish: false,
      pairs: [
        ['Bulk xToOne lab one', 'Bulk xToOne target one'],
        ['Bulk xToOne lab two', 'Bulk xToOne target two'],
      ],
    });

    await openBulkPublishConfirmation(page);
    await expect(dialog.root).toContainText(
      'not published yet and might lead to unexpected behavior'
    );
    await expect(dialog.root).toContainText(/2\s+relations\s+out of\s+2\s+entries/i);
    await expect(dialog.publishButton).toBeVisible();

    await dialog.cancelButton.click();
    await expect(dialog.root).toBeHidden();
  });

  test('does not warn when bulk publishing relation-lab entries linked to published targets only', async ({
    page,
    seed,
  }) => {
    const dialog = new DraftRelationsDialog(page);

    await selectTwoLabsWithTargets(page, seed, {
      field: BIDIRECTIONAL_M2M_LAB_FIELD,
      publish: true,
      pairs: [
        ['Bulk published lab one', 'Bulk published M2M one'],
        ['Bulk published lab two', 'Bulk published M2M two'],
      ],
    });

    await openBulkPublishConfirmation(page);
    await expect(dialog.root).toContainText('Are you sure you want to publish these entries?');
    await expect(dialog.root).not.toContainText(
      'not published yet and might lead to unexpected behavior'
    );

    await dialog.cancelButton.click();
    await expect(dialog.root).toBeHidden();
  });

  test('does not warn when bulk publishing relation-lab entries with xToOne published targets only', async ({
    page,
    seed,
  }) => {
    const dialog = new DraftRelationsDialog(page);

    await selectTwoLabsWithTargets(page, seed, {
      field: 'manyToOne',
      publish: true,
      pairs: [
        ['Bulk published xToOne lab one', 'Bulk published xToOne one'],
        ['Bulk published xToOne lab two', 'Bulk published xToOne two'],
      ],
    });

    await openBulkPublishConfirmation(page);
    await expect(dialog.root).toContainText('Are you sure you want to publish these entries?');
    await expect(dialog.root).not.toContainText(
      'not published yet and might lead to unexpected behavior'
    );

    await dialog.cancelButton.click();
    await expect(dialog.root).toBeHidden();
  });
});
