import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage } from '../../pages';
import { ComponentField } from '../../pages/content-manager/component-field';

type Field = {
  name: string;
  value: string;
  role?: 'combobox' | 'textbox';
  component?: {
    isSingle: boolean;
  };
};

const UNIQUE_UID = 'api::unique.unique';

test.describe('Uniqueness', () => {
  // The French locale of `with-admin`, the only data the tests use. Each test creates entries
  // with the same values, so the database goes back before each one.
  test.use({
    seedPlan: { locales: [{ code: 'fr', name: 'French (fr)' }] },
    resetScope: 'test',
  });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.locales).toHaveLength(1);
    await page.goto('/admin');
    await new ListViewPage(page).open('Unique');
  });

  const SCALAR_FIELDS: Field[] = [
    { name: 'uniqueString', value: 'unique' },
    { name: 'uniqueNumber', value: '10' },
    { name: 'uniqueEmail', value: 'test@strapi.io' },
    { name: 'uniqueDate', value: '01/01/2024', role: 'combobox' },
    { name: 'UID', value: 'unique' },
  ];

  const SINGLE_COMPONENT_FIELDS: Field[] = [
    { name: 'ComponentTextShort', value: 'unique', component: { isSingle: true } },
    { name: 'ComponentTextLong', value: 'unique', component: { isSingle: true } },
    { name: 'ComponentNumberInteger', value: '10', component: { isSingle: true } },
    { name: 'ComponentNumberFloat', value: '3.14', component: { isSingle: true } },
    { name: 'ComponentEmail', value: 'test@strapi.io', component: { isSingle: true } },
  ];

  const REPEATABLE_COMPONENT_FIELDS: Field[] = [
    { name: 'ComponentTextShort', value: 'unique', component: { isSingle: false } },
    { name: 'ComponentTextLong', value: 'unique', component: { isSingle: false } },
    { name: 'ComponentNumberInteger', value: '10', component: { isSingle: false } },
    { name: 'ComponentNumberFloat', value: '3.14', component: { isSingle: false } },
    { name: 'ComponentEmail', value: 'test@strapi.io', component: { isSingle: false } },
  ];

  const FIELDS_TO_TEST = [
    ...SCALAR_FIELDS,
    ...SINGLE_COMPONENT_FIELDS,
    ...REPEATABLE_COMPONENT_FIELDS,
  ] as const satisfies Array<Field>;

  /**
   * The `unique` content type nests the component with every unique field (`nestedUnique`) in a
   * single component (`identifiers`) and in a repeatable one (`repeatableIdentifiers`).
   */
  const openComponent = async (page: Page, field: Field) => {
    if (!field.component) {
      return;
    }
    await new ComponentField(
      page,
      field.component.isSingle ? 'identifiers' : 'repeatableIdentifiers'
    ).addEmptyEntry();
    await new ComponentField(page, 'nestedUnique').addEmptyEntry();
  };

  const fieldInput = (entry: EditViewPage, field: Field) =>
    field.role === 'combobox' ? entry.dateField(field.name) : entry.textField(field.name);

  const fillField = async (page: Page, field: Field) => {
    await openComponent(page, field);
    await fieldInput(new EditViewPage(page), field).fill(field.value);
  };

  const clickSave = async (entry: EditViewPage) => {
    await entry.tab('Draft').click();
    await expect(entry.saveButton).toBeEnabled();
    await entry.saveAndWait();
  };

  const createNewEntry = async (list: ListViewPage, entry: EditViewPage) => {
    await list.createEntry();
    await entry.waitFor('Create an entry');
  };

  /**
   * @note the unique content type is set up with every type of document level unique field.
   * We are testing that uniqueness is enforced for these fields across all entries of a content type in the same locale.
   */
  FIELDS_TO_TEST.forEach((field) => {
    const isComponent = 'component' in field;
    const isSingleComponentField = isComponent && field.component?.isSingle === true;
    const isRepeatableComponentField = isComponent && field.component?.isSingle === false;

    let fieldDescription = 'scalar field';
    if (isComponent) {
      fieldDescription = isSingleComponentField
        ? 'single component field'
        : 'repeatable component field';
    }

    test(`A user should not be able to duplicate the ${field.name} ${fieldDescription} value in the same content type and dimensions (locale + publication state).`, async ({
      page,
      browserName,
    }) => {
      // TODO: there is a webkit bug to be fixed
      test.fixme(browserName === 'webkit', 'there is a webkit bug to be fixed');

      const list = new ListViewPage(page);
      const entry = new EditViewPage(page);

      await createNewEntry(list, entry);
      await fillField(page, field);

      if (isRepeatableComponentField) {
        // If the field is a repeatable component field, we add an entry and fill
        // it with the same value to test uniqueness within the same entity.
        const repeatable = new ComponentField(page, 'repeatableIdentifiers');
        await repeatable.addAnotherEmptyEntry();
        await expect(repeatable.expandedEntries).toHaveCount(1);
        await new ComponentField(page, 'nestedUnique').addEmptyEntry();
        await repeatable.expandedEntryTextField(field.name).fill(field.value);

        await clickSave(entry);

        await entry.publishButton.click();
        await entry.dismissError('2 errors occurred');

        await repeatable.deleteEntry(2);
      }

      await clickSave(entry);
      await list.open('Unique');

      await createNewEntry(list, entry);
      await fillField(page, field);
      await clickSave(entry);
      await entry.publishAndWait();

      await list.open('Unique');

      await createNewEntry(list, entry);
      await fillField(page, field);
      await clickSave(entry);

      await entry.publishButton.click();
      await entry.dismissError('This attribute must be unique');

      await list.open('Unique');
      await list.selectLocale('French (fr)');

      await createNewEntry(list, entry);
      await expect(page).toHaveURL(new RegExp(`/${UNIQUE_UID}/create\\?.*locale\\]=fr`));
      await fillField(page, field);
      await clickSave(entry);
      await entry.publishAndWait();
    });
  });
});
