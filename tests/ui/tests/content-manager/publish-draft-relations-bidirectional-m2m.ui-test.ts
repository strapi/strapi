import type { Page } from '@playwright/test';

import { test } from '../../fixtures';
import { EditViewPage, ListViewPage } from '../../pages';

import {
  BIDIRECTIONAL_M2M_LAB_FIELD,
  connectRelationTarget,
  createRelationLab,
  expectDraftRelationsDialog,
  expectNoDraftRelationsDialog,
  seedRelationTargets,
} from './draft-relations';

/** Creates an article with a title and saves it, and stays on its edit view. */
const createArticle = async (page: Page, title: string) => {
  const list = new ListViewPage(page);
  const entry = new EditViewPage(page);

  await list.open('Article');
  await list.createEntry();
  await entry.waitFor('Create an entry');
  await entry.textField('title').fill(title);
};

test.describe('Publish draft-relations warning — bidirectional M2M regression', () => {
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('shows the M2M warning when authors link to a draft-only entry', async ({ page, seed }) => {
    await seed({ entries: [{ uid: 'api::author.author', data: { name: 'Coach Beard' } }] });

    await createArticle(page, 'Article with draft author');
    await connectRelationTarget(page, 'authors', 'Coach Beard', 'draft');
    await new EditViewPage(page).saveAndWait();

    await expectDraftRelationsDialog(page, 'm2m');
  });

  test('does not warn when authors link to a document that is already published', async ({
    page,
    seed,
  }) => {
    const authorName = 'Jane Smith';
    await seed({
      entries: [{ uid: 'api::author.author', data: { name: authorName }, status: 'published' }],
    });

    await createArticle(page, 'Article with published author');
    await connectRelationTarget(page, 'authors', authorName, 'published');
    await new EditViewPage(page).saveAndWait();

    await expectNoDraftRelationsDialog(page);
  });

  test('relation-lab manyToManyBi warns when the target document is draft-only', async ({
    page,
    seed,
  }) => {
    const targetName = 'Draft-only M2M target';

    await seedRelationTargets(seed, [{ name: targetName, publish: false }]);
    await createRelationLab(page, 'Lab draft M2M target');
    await connectRelationTarget(page, BIDIRECTIONAL_M2M_LAB_FIELD, targetName, 'draft');

    await expectDraftRelationsDialog(page, 'm2m');
  });

  test('relation-lab manyToManyBi does not warn when the target document is already published', async ({
    page,
    seed,
  }) => {
    const targetName = 'Published M2M target';

    await seedRelationTargets(seed, [{ name: targetName, publish: true }]);
    await createRelationLab(page, 'Lab published M2M target');
    await connectRelationTarget(page, BIDIRECTIONAL_M2M_LAB_FIELD, targetName, 'published');

    await expectNoDraftRelationsDialog(page);
  });

  test('relation-lab with both xToOne and bidirectional M2M draft targets uses the danger modal', async ({
    page,
    seed,
  }) => {
    await seedRelationTargets(seed, [
      { name: 'Mixed M2M target', publish: false },
      { name: 'Mixed xToOne target', publish: false },
    ]);

    await createRelationLab(page, 'Mixed relations lab');
    await connectRelationTarget(page, 'manyToOne', 'Mixed xToOne target', 'draft');
    await connectRelationTarget(page, BIDIRECTIONAL_M2M_LAB_FIELD, 'Mixed M2M target', 'draft');

    await expectDraftRelationsDialog(page, 'mixed');
  });
});
