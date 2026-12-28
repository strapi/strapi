import { test } from '../../fixtures';

import {
  connectRelationTarget,
  createRelationLab,
  expectDraftRelationsDialog,
  expectNoDraftRelationsDialog,
  seedRelationTargets,
} from './draft-relations';

/**
 * Multi-target unidirectional relation-lab fields (oneToMany, manyToMany). They warn like xToOne
 * relations. The single-target ones are in publish-draft-relations-unidirectional-to-one.ui-test.ts.
 */
test.describe('Publish draft-relations warning — xToOne-style relations', () => {
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('relation-lab oneToMany warns when the target document is draft-only', async ({
    page,
    seed,
  }) => {
    const targetName = 'oneToMany draft-only target';

    await seedRelationTargets(seed, [{ name: targetName, publish: false }]);
    await createRelationLab(page, 'Lab oneToMany draft target');
    await connectRelationTarget(page, 'oneToMany', targetName, 'draft');

    await expectDraftRelationsDialog(page, 'xToOne');
  });

  test('relation-lab oneToMany does not warn when the target document is already published', async ({
    page,
    seed,
  }) => {
    const targetName = 'oneToMany published target';

    await seedRelationTargets(seed, [{ name: targetName, publish: true }]);
    await createRelationLab(page, 'Lab oneToMany published target');
    await connectRelationTarget(page, 'oneToMany', targetName, 'published');

    await expectNoDraftRelationsDialog(page);
  });

  test('relation-lab unidirectional manyToMany warns when the target document is draft-only', async ({
    page,
    seed,
  }) => {
    const targetName = 'Uni M2M draft-only target';

    await seedRelationTargets(seed, [{ name: targetName, publish: false }]);
    await createRelationLab(page, 'Lab uni M2M draft target');
    await connectRelationTarget(page, 'manyToMany', targetName, 'draft');

    await expectDraftRelationsDialog(page, 'xToOne');
  });

  test('relation-lab unidirectional manyToMany does not warn when the target document is already published', async ({
    page,
    seed,
  }) => {
    const targetName = 'Uni M2M published target';

    await seedRelationTargets(seed, [{ name: targetName, publish: true }]);
    await createRelationLab(page, 'Lab uni M2M published target');
    await connectRelationTarget(page, 'manyToMany', targetName, 'published');

    await expectNoDraftRelationsDialog(page);
  });

  test('relation-lab oneToMany warns when linked to both published and draft-only targets', async ({
    page,
    seed,
  }) => {
    await seedRelationTargets(seed, [
      { name: 'O2M mixed published target', publish: true },
      { name: 'O2M mixed draft target', publish: false },
    ]);

    await createRelationLab(page, 'Lab O2M mixed targets');
    await connectRelationTarget(page, 'oneToMany', 'O2M mixed published target', 'published');
    await connectRelationTarget(page, 'oneToMany', 'O2M mixed draft target', 'draft');

    await expectDraftRelationsDialog(page, 'xToOne');
  });
});
