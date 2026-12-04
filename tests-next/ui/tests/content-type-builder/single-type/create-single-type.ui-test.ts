import { expect, test } from '../../../fixtures';
import { Navigation } from '../../../components';
import { ContentTypeBuilderPage, EditViewPage } from '../../../pages';
import { createContentType, type FieldSpec } from '../fields';

test.describe('Create single type with all field types', () => {
  // Each test creates the same type: the next test gets the app back.
  test.use({ resetScope: 'test', changesSchema: true });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
    await new ContentTypeBuilderPage(page).openHome();
  });

  const advancedRequired = { required: true };
  const advancedRegex = { required: true, regexp: '^(?!.*fail).*' };

  // The legacy test added the lists below to one type, in one save. It takes more than the 30 s of
  // a test on WebKit, so each list is now a test of its own, which creates the type. The scalar
  // fields make two lists: in one test they took 28–31 s on CI.
  const textAndNumberFields: FieldSpec[] = [
    { type: 'text', name: 'testtext', advanced: advancedRegex },
    { type: 'boolean', name: 'testboolean', advanced: advancedRequired },
    { type: 'blocks', name: 'testblocks', advanced: advancedRequired },
    { type: 'json', name: 'testjson', advanced: advancedRequired },
    {
      type: 'number',
      name: 'testinteger',
      number: { format: 'integer' },
      advanced: advancedRequired,
    },
    {
      type: 'number',
      name: 'testbiginteger',
      number: { format: 'big integer' },
      advanced: advancedRequired,
    },
    {
      type: 'number',
      name: 'testdecimal',
      number: { format: 'decimal' },
      advanced: advancedRequired,
    },
    { type: 'email', name: 'testemail', advanced: advancedRequired },
  ];

  const dateMediaAndChoiceFields: FieldSpec[] = [
    {
      type: 'date',
      name: 'testdateonlydate',
      date: { format: 'date' },
      advanced: advancedRequired,
    },
    {
      type: 'date',
      name: 'testdatetime',
      date: { format: 'time' },
      advanced: advancedRequired,
    },
    {
      type: 'date',
      name: 'testdatedatetime',
      date: { format: 'datetime' },
      advanced: advancedRequired,
    },
    { type: 'password', name: 'testpassword', advanced: advancedRequired },
    {
      type: 'media',
      name: 'testmediasingle',
      media: { multiple: false },
      advanced: advancedRequired,
    },
    {
      type: 'media',
      name: 'testmediamultiple',
      media: { multiple: true },
      advanced: advancedRequired,
    },
    {
      type: 'enumeration',
      name: 'testenumeration',
      enumeration: { values: ['first', 'second', 'third'] },
      advanced: advancedRequired,
    },
    { type: 'markdown', name: 'testmarkdown', advanced: advancedRequired },
  ];

  const relationFields: FieldSpec[] = [
    {
      type: 'relation',
      name: 'testonewayrelation',
      relation: {
        type: 'oneWay',
        target: { select: 'Article', name: 'testonewayrelationtarget' },
      },
    },
    {
      type: 'relation',
      name: 'testmanywayrelation',
      relation: {
        type: 'manyWay',
        target: { select: 'Article', name: 'testmanywayrelationtarget' },
      },
    },
  ];

  const componentFields: FieldSpec[] = [
    // New single component with a new category
    {
      type: 'component',
      name: 'testnewcomponentnewcategory',
      component: {
        options: {
          repeatable: false,
          name: 'testnewcomponentnewcategory',
          icon: 'alien',
          categoryCreate: 'testcategory',
          attributes: [
            {
              type: 'text',
              name: 'testnewcompotext',
              advanced: advancedRegex,
            },
          ],
        },
      },
    },
    // New repeatable component with existing category
    {
      type: 'component',
      name: 'testnewcomponentexistingcategory',
      component: {
        options: {
          repeatable: true,
          name: 'testnewcomponentrepeatable',
          icon: 'moon',
          categorySelect: 'testcategory',
          attributes: [
            {
              type: 'text',
              name: 'testexistingcompotext',
              advanced: advancedRegex,
            },
          ],
        },
      },
    },
    // Existing component with existing category
    {
      type: 'component',
      name: 'testexistingcomponentexistingcategory',
      component: {
        useExisting: 'testnewcomponentnewcategory',
        options: {
          repeatable: false,
          name: 'testexistingcomponent',
          icon: 'globe',
          categorySelect: 'testcategory',
        },
      },
    },
    // Dynamic zone
    {
      type: 'dz',
      name: 'testdynamiczone',
      dz: {
        components: [
          {
            type: 'component',
            name: 'testdznewcomponentnewcategory',
            component: {
              options: {
                repeatable: false,
                name: 'testnewcomponentnewcategory',
                icon: 'paint',
                categoryCreate: 'testcategory',
                attributes: [
                  {
                    type: 'text',
                    name: 'testdzcompotext',
                    advanced: advancedRegex,
                  },
                ],
              },
            },
          },
        ],
      },
    },
  ];

  const options = {
    name: 'Secret Document',
    singularId: 'secret-document',
  };

  test(
    'Can create a single type with all field types: text and number fields',
    { tag: ['@critical', '@smoke'] },
    async ({ page }) => {
      await createContentType(page, 'single', { ...options, attributes: textAndNumberFields });

      // Verify the single type is usable in the Content Manager. Single types open directly to the
      // edit form (no list view), so the fields should render. Closes #2 (visible in CM).
      const entry = new EditViewPage(page);
      await new Navigation(page).openContentManager(options.name);
      await expect(entry.textField('testtext')).toBeVisible();
      await expect(entry.checkbox('testboolean')).toBeVisible();
      await expect(entry.textField('testemail')).toBeVisible();
    }
  );

  test(
    'Can create a single type with all field types: date, media and choice fields',
    { tag: ['@critical', '@smoke'] },
    async ({ page }) => {
      await createContentType(page, 'single', { ...options, attributes: dateMediaAndChoiceFields });
    }
  );

  test(
    'Can create a single type with all field types: relations',
    { tag: ['@critical', '@smoke'] },
    async ({ page }) => {
      await createContentType(page, 'single', { ...options, attributes: relationFields });
    }
  );

  test(
    'Can create a single type with all field types: components and dynamic zone',
    { tag: ['@critical', '@smoke'] },
    async ({ page }) => {
      await createContentType(page, 'single', { ...options, attributes: componentFields });
    }
  );
});
