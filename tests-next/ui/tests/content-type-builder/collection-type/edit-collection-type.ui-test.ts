import { expect, test } from '../../../fixtures';
import { ContentTypeBuilderPage } from '../../../pages';

test.describe('Edit collection type', () => {
  // Each test changes the schema its own way: the next test gets the app back.
  test.use({ resetScope: 'test', changesSchema: true });

  // use existing type to avoid extra resets and flakiness
  const ctName = 'Article';

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
    await new ContentTypeBuilderPage(page).open(ctName);
  });

  // Tests for GH#21398
  test('Can update relation of type manyToOne to oneToOne', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);
    const dialog = builder.fieldDialog;

    // Create relation in Content-Type Builder
    await builder.addRelation();
    await dialog.relationKind('manyToOne').click();
    await dialog.selectRelationTarget('Products');
    await dialog.finish();
    await builder.save();

    await expect(builder.field('product')).toBeVisible();

    // update relation in Content-Type Builder to oneToOne. The legacy test clicked the first kind
    // button, `has one` (oneWay), whatever the test name says: a oneToOne also renames the field
    // on the target (`articles` to `article`), and the builder then warns that the data is lost.
    await builder.editField('product');
    await dialog.relationKind('oneWay').click();
    await dialog.finish();
    await builder.save();
    await expect(builder.field('product')).toBeVisible();
  });

  test('Can toggle internationalization', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);

    // toggle off
    await builder.editType();
    await builder.typeDialog.toggle('Internationalization', { confirm: true });
    await builder.typeDialog.finish();
    await builder.save();
    await expect(builder.heading(ctName)).toBeVisible();

    // toggle on - we see that the "off" worked because here it doesn't prompt to confirm data loss
    await builder.editType();
    await builder.typeDialog.toggle('Internationalization');
    await builder.typeDialog.finish();
    await builder.save();
    await expect(builder.heading(ctName)).toBeVisible();
  });

  test('Can toggle draft&publish', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);

    // toggle off
    await builder.editType();
    await builder.typeDialog.toggle('Draft & publish', { confirm: true });
    await builder.typeDialog.finish();
    await builder.save();
    await expect(builder.heading(ctName)).toBeVisible();

    // toggle on - we see that the "off" worked because here it doesn't prompt to confirm data loss
    await builder.editType();
    await builder.typeDialog.toggle('Draft & publish');
    await builder.typeDialog.finish();
    await builder.save();
    await expect(builder.heading(ctName)).toBeVisible();
  });

  test('Can add a field with default value', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);
    const dialog = builder.fieldDialog;

    await builder.addAnotherField();
    await dialog.pickType('Text');
    await dialog.name.fill('testfield');
    await dialog.tab('Advanced settings').click();
    await dialog.textbox('Default value').fill('mydefault');
    await dialog.finish();
    await builder.save();

    await expect(builder.heading(ctName)).toBeVisible();
  });

  /**
   * TODO: This test is flaky likely due to an actual display bug
   * where specific circumstances (demonstrated here) cause a modal to close/reopen on the first click
   * instead of triggering the submit
   * */
  test('Can configure advanced settings for multiple fields sequentially', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);
    const dialog = builder.fieldDialog;
    const fieldsToAdd = [
      {
        name: 'testfield',
        defaultValue: 'mydefault',
      },
      {
        name: 'testfield2',
        defaultValue: 'mydefault2',
      },
    ];

    for (const field of fieldsToAdd) {
      await builder.addAnotherField();
      await dialog.pickType('Text');
      await dialog.name.fill(field.name);

      // This ensures that the modal state management correctly resets the active
      // tab when adding/editing multiple fields sequentially
      await expect(dialog.tab('Basic settings')).toHaveAttribute('data-state', 'active');
      await expect(dialog.tab('Advanced settings')).toHaveAttribute('data-state', 'inactive');

      await dialog.tab('Advanced settings').click();
      await dialog.textbox('Default value').fill(field.defaultValue);
      await dialog.finish();
    }

    await builder.save();

    await expect(builder.heading(ctName)).toBeVisible();
  });

  test('Can change type name', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);
    const newname = 'New name';

    await builder.editType();
    await builder.typeDialog.displayName.fill(newname);
    await builder.typeDialog.finish();
    await builder.save();

    await expect(builder.heading(newname)).toBeVisible();
  });

  test('Can delete type', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);

    await builder.editType();
    // Accepts the browser's own confirm
    await builder.typeDialog.delete();
    await builder.save();

    await expect(builder.heading(ctName)).toBeHidden();
  });

  test('Can enable localization on a content type, create a text field, disable internationalization on the field and enable uniqueness on the same field', async ({
    page,
  }) => {
    const builder = new ContentTypeBuilderPage(page);
    const dialog = builder.fieldDialog;

    // Create a text field
    await builder.addAnotherField();
    await dialog.pickType('Text');
    await dialog.name.fill('localizedField');
    await dialog.finish();
    await builder.save();
    await expect(builder.heading(ctName)).toBeVisible();

    // Disable internationalization on the field
    await builder.editField('localizedField');
    await dialog.tab('Advanced settings').click();
    await dialog.checkbox('Enable localization for this field').click();
    await dialog.finish();
    await builder.save();
    await expect(builder.heading(ctName)).toBeVisible();

    // Enable uniqueness on the field
    await builder.editField('localizedField');
    await dialog.tab('Advanced settings').click();
    await dialog.checkbox('Unique field').click();
    await dialog.finish();
    await builder.save();
    await expect(builder.heading(ctName)).toBeVisible();
  });
});
