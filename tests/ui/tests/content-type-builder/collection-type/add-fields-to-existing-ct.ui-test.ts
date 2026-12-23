import type { Page } from '@playwright/test';

import { expect, test } from '../../../fixtures';
import { DynamicZone, EditViewPage, ListViewPage } from '../../../pages';
import { addFieldsToContentType, type FieldSpec } from '../fields';

const component: FieldSpec = {
  type: 'component',
  name: 'testcomponent',
  component: {
    options: {
      repeatable: false,
      name: 'TestComponent',
      icon: 'alien',
      categoryCreate: 'testcategorycomp',
      attributes: [{ type: 'text', name: 'componenttext' }],
    },
  },
};

const relation: FieldSpec = {
  type: 'relation',
  name: 'testrelation',
  relation: {
    type: 'oneWay',
    target: { select: 'Author' },
  },
};

const dz: FieldSpec = {
  type: 'dz',
  name: 'testdz',
  dz: {
    components: [
      {
        type: 'component',
        name: 'TestDZComponent',
        component: {
          options: {
            repeatable: false,
            name: 'TestDZComponent',
            icon: 'moon',
            categoryCreate: 'testcategorydz',
            attributes: [{ type: 'text', name: 'dztext' }],
          },
        },
      },
    ],
  },
};

test.describe(
  'CTB - Add component, DZ, and relation to existing CT',
  { tag: ['@critical', '@smoke'] },
  () => {
    // The legacy test added each field to Article in a save of its own: three saves and restarts,
    // which took 31 s on CI. Each save is now a test of its own. They add different fields and each
    // checks only its own, so they share the file's schema, and the app is restored after the file.
    test.use({ changesSchema: true });

    test.beforeEach(async ({ page }) => {
      await page.goto('/admin');
    });

    const openNewArticle = async (page: Page) => {
      const list = new ListViewPage(page);
      await list.open('Article');
      await list.createEntry();
    };

    test('Adding a component, DZ, and relation to an existing CT renders them in the CM editor: component', async ({
      page,
    }) => {
      await addFieldsToContentType(page, 'Article', [component]);
      await openNewArticle(page);

      await expect(new EditViewPage(page).text('testcomponent', { exact: false })).toBeVisible();
    });

    test('Adding a component, DZ, and relation to an existing CT renders them in the CM editor: relation', async ({
      page,
    }) => {
      await addFieldsToContentType(page, 'Article', [relation]);
      await openNewArticle(page);

      await expect(new EditViewPage(page).relationField('testrelation')).toBeVisible();
    });

    test('Adding a component, DZ, and relation to an existing CT renders them in the CM editor: dynamic zone', async ({
      page,
    }) => {
      await addFieldsToContentType(page, 'Article', [dz]);
      await openNewArticle(page);

      await expect(new DynamicZone(page, 'testdz').addComponentButton).toBeVisible();
    });
  }
);
