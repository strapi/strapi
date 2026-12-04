import { expect, test } from '../../../fixtures';
import { DynamicZone, EditViewPage, ListViewPage } from '../../../pages';
import { addFieldsToContentType, type FieldSpec } from '../fields';

test.describe(
  'CTB - Add component, DZ, and relation to existing CT',
  { tag: ['@critical', '@smoke'] },
  () => {
    test.use({ changesSchema: true });

    test.beforeEach(async ({ page }) => {
      await page.goto('/admin');
    });

    test('Adding a component, DZ, and relation to an existing CT renders them in the CM editor', async ({
      page,
    }) => {
      // Each field type is added in a separate call + restart.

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

      await addFieldsToContentType(page, 'Article', [component]);
      await addFieldsToContentType(page, 'Article', [relation]);
      await addFieldsToContentType(page, 'Article', [dz]);

      // Navigate to CM and verify all three fields render in the edit view
      const list = new ListViewPage(page);
      const entry = new EditViewPage(page);
      await list.open('Article');
      await list.createEntry();

      await expect(entry.text('testcomponent', { exact: false })).toBeVisible();
      await expect(new DynamicZone(page, 'testdz').addComponentButton).toBeVisible();
      await expect(entry.relationField('testrelation')).toBeVisible();
    });
  }
);
