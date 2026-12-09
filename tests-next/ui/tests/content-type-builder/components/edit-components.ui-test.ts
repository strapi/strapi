import { expect, test } from '../../../fixtures';
import { ContentTypeBuilderPage } from '../../../pages';
import {
  addFields,
  createComponent,
  createContentType,
  expectFieldsListed,
  type FieldSpec,
} from '../fields';

test.describe('Update a new component', () => {
  // Each test changes the component the beforeEach creates: the next test gets the app back.
  test.use({ resetScope: 'test', changesSchema: true });

  const originalAttributes = [{ type: 'text', name: 'testtext' }] satisfies FieldSpec[];

  const addedAttribute: FieldSpec = {
    type: 'text',
    name: 'addedtext',
    advanced: { required: true, regexp: '^(?!.*fail).*' },
  };

  const componentAttributeName = 'mycomponentname';

  const singleType = {
    attributes: [
      {
        component: {
          useExisting: 'SomeComponent',
          options: {
            name: componentAttributeName,
          },
        },
        type: 'component',
        name: componentAttributeName,
      },
    ],
    name: 'Singletypepage',
  };

  const collectionType = {
    attributes: [
      {
        component: {
          useExisting: 'SomeComponent',
          options: {
            name: componentAttributeName,
          },
        },
        type: 'component',
        name: componentAttributeName,
      },
    ],
    name: 'Mycollectiontype',
  };

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');

    const options = {
      name: 'SomeComponent',
      categoryCreate: 'BlogPosts',
      icon: 'paint',
      attributes: originalAttributes,
    };

    // The legacy setup saved each of the three, three restarts per test: one save is enough, the
    // builder keeps the unsaved component for the types that use it.
    await createComponent(page, { ...options, save: false });
    await createContentType(page, 'collection', { ...collectionType, save: false });
    await createContentType(page, 'single', { ...singleType, save: false });
    await new ContentTypeBuilderPage(page).save();
  });

  test('Add attribute to component', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);

    await builder.open('SomeComponent');
    await builder.addFieldToComponent();
    await addFields(page, [addedAttribute]);
    await builder.save();
    await expectFieldsListed(page, 'SomeComponent', [addedAttribute]);

    // confirm that it exists in the content type this component was in
    await builder.open(collectionType.name);
    await expect(builder.field(addedAttribute.name!)).toBeVisible();

    // confirm that it exists in the single type this component was in
    await builder.open(singleType.name);
    await expect(builder.field(addedAttribute.name!)).toBeVisible();
  });

  test('Remove attribute from component', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);
    const removedAttribute = originalAttributes[0];

    // confirm that it initially exists in the content type this component was in
    await builder.open(collectionType.name);
    await expect(builder.field(removedAttribute.name)).toBeVisible();

    // confirm that it initially exists in the single type this component was in
    await builder.open(singleType.name);
    await expect(builder.field(removedAttribute.name)).toBeVisible();

    await builder.open('SomeComponent');
    await builder.deleteField(removedAttribute.name);
    await builder.save();
    await expectFieldsListed(page, 'SomeComponent', []);

    // confirm that it no longer exists in the content type this component was in
    await builder.open(collectionType.name);
    await expect(builder.field(removedAttribute.name)).toBeHidden();

    // confirm that it no longer exists in the single type this component was in
    await builder.open(singleType.name);
    await expect(builder.field(removedAttribute.name)).toBeHidden();
  });

  test('delete component', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);

    // confirm it exists in collection type
    await builder.open(collectionType.name);
    await expect(builder.field(componentAttributeName)).toBeVisible();

    // confirm it exists in single type
    await builder.open(singleType.name);
    await expect(builder.field(componentAttributeName)).toBeVisible();

    // confirm it exists in navigation
    await expect(builder.menuLink('SomeComponent')).toBeVisible();

    // delete it
    await builder.open('SomeComponent');
    await builder.editType();
    await builder.typeDialog.delete();
    await builder.save();

    // confirm that it no longer exists in the content type this component was in
    await builder.open(collectionType.name);
    await expect(builder.field(componentAttributeName)).toBeHidden();

    // confirm that it no longer exists in the single type this component was in
    await builder.open(singleType.name);
    await expect(builder.field(componentAttributeName)).toBeHidden();

    // confirm that is not longer exists in the navigation
    await expect(builder.menuLink('SomeComponent')).toBeHidden();
  });
});
