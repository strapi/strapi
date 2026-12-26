import { test } from '../../fixtures';

import {
  connectRelationTarget,
  createRelationLab,
  expectDraftRelationsDialog,
  expectNoDraftRelationsDialog,
  seedRelationTargets,
} from './draft-relations';

/**
 * xToOne-style relation-lab fields (unidirectional, stripped on publish) with a single target.
 * The to-many ones (oneToMany, manyToMany) are in
 * publish-draft-relations-unidirectional-to-many.ui-test.ts.
 */
const TO_ONE_LAB_FIELDS = ['manyToOne', 'oneToOne'] as const;

test.describe('Publish draft-relations warning — xToOne-style relations', () => {
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  for (const field of TO_ONE_LAB_FIELDS) {
    test(`relation-lab ${field} warns when the target document is draft-only`, async ({
      page,
      seed,
    }) => {
      const targetName = `${field} draft-only target`;

      await seedRelationTargets(seed, [{ name: targetName, publish: false }]);
      await createRelationLab(page, `Lab ${field} draft target`);
      await connectRelationTarget(page, field, targetName, 'draft');

      await expectDraftRelationsDialog(page, 'xToOne');
    });

    test(`relation-lab ${field} does not warn when the target document is already published`, async ({
      page,
      seed,
    }) => {
      const targetName = `${field} published target`;

      await seedRelationTargets(seed, [{ name: targetName, publish: true }]);
      await createRelationLab(page, `Lab ${field} published target`);
      await connectRelationTarget(page, field, targetName, 'published');

      await expectNoDraftRelationsDialog(page);
    });
  }
});
