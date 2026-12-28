import { test } from '../../../fixtures';
import { createComponent, type FieldSpec } from '../fields';

test.describe('Create a new component', () => {
  // The split tests below create the same component: the next test gets the app back.
  test.use({ resetScope: 'test', changesSchema: true });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('Can create a component with a new category', async ({ page }) => {
    const options = {
      name: 'TestNewComponent',
      categoryCreate: 'BlogPosts',
      icon: 'paint',
      attributes: [
        {
          type: 'text',
          name: 'sometextfield',
        },
      ],
    };

    await createComponent(page, options);
  });

  const advancedRequired = { required: true };
  const advancedRegex = { required: true, regexp: '^(?!.*fail).*' };

  // The legacy test added the lists below to one component, in one save. It takes more than the
  // 30 s of a test on WebKit, so each list is now a test of its own. The scalar fields make two
  // lists: in one test they took 28 s on CI.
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
    { type: 'date', name: 'testdatetime', date: { format: 'time' }, advanced: advancedRequired },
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
      name: 'comptestonewayrelation',
      relation: {
        type: 'oneWay',
        target: { select: 'Article', name: 'comptestonewayrelationtarget' },
      },
    },
    {
      type: 'relation',
      name: 'comptestmanywayrelation',
      relation: {
        type: 'manyWay',
        target: { select: 'Article', name: 'comptestmanywayrelationtarget' },
      },
    },
  ];

  const componentFields: FieldSpec[] = [
    // new single component with new category
    {
      type: 'component',
      name: 'testnewcomponentnewcategory',
      component: {
        options: {
          repeatable: false,
          name: 'testnewcomponent2',
          icon: 'alien',
          categoryCreate: 'testcategory',
          attributes: [{ type: 'text', name: 'testnewcompotext' }],
        },
      },
    },
    // new repeatable component with existing category
    {
      type: 'component',
      name: 'testnewcomponentexistingcategory',
      component: {
        options: {
          repeatable: true,
          name: 'testnewcomponent3',
          icon: 'moon',
          categorySelect: 'testcategory',
          attributes: [{ type: 'text', name: 'testexistingcompotext' }],
        },
      },
    },
    // existing component with existing category
    {
      type: 'component',
      name: 'testexistingcomponentexistingcategory',
      component: {
        useExisting: 'testnewcomponentnewcategory',
        options: {
          repeatable: false,
          name: 'testexistingcomponentexistingcategory',
          icon: 'globe',
          categorySelect: 'testcategory',
        },
      },
    },
  ];

  const options = {
    name: 'ArticlesComponent',
    categorySelect: 'product', // use a category we know exists in the test data
    icon: 'paint',
  };

  test('Can create a component with all field types: text and number fields', async ({ page }) => {
    await createComponent(page, { ...options, attributes: textAndNumberFields });
  });

  test('Can create a component with all field types: date, media and choice fields', async ({
    page,
  }) => {
    await createComponent(page, { ...options, attributes: dateMediaAndChoiceFields });
  });

  test('Can create a component with all field types: relations', async ({ page }) => {
    await createComponent(page, { ...options, attributes: relationFields });
  });

  test('Can create a component with all field types: components', async ({ page }) => {
    await createComponent(page, { ...options, attributes: componentFields });
  });
});
