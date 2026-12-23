import { expect, test } from '../../../fixtures';
import { ContentTypeBuilderPage } from '../../../pages';

test.describe('Content Type UID Generation', () => {
  // Each test creates its own type, which the other doesn't read: the file's app is restored
  // once, after its last test.
  test.use({ changesSchema: true });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
    await new ContentTypeBuilderPage(page).openHome();
  });

  test('Should generate UID from singular name, not display name', async ({ page }) => {
    const builder = new ContentTypeBuilderPage(page);
    const dialog = builder.typeDialog;

    // Create a new collection type
    await builder.startContentType('collection');
    await expect(dialog.title('Create a collection type')).toBeVisible();

    // Fill in "Members" as display name
    await dialog.displayName.fill('Members');

    // Wait for auto-generation
    await expect(dialog.singularId).toHaveValue('members');

    // manually change singular name to "member"
    await dialog.singularId.clear();
    await dialog.singularId.fill('member');

    // Verify it has the value we set
    await expect(dialog.singularId).toHaveValue('member');

    // Verify plural name is "members"
    await expect(dialog.pluralId).toHaveValue('members');

    // Continue to add fields
    await dialog.continue();

    // Add a field
    await builder.addNewField();

    // Select Text field type
    await builder.fieldDialog.pickType('Text');

    // Fill in field name
    await builder.fieldDialog.name.fill('title');

    // Finish adding the field
    await builder.fieldDialog.finish();

    // Save the content type
    await builder.save();

    // After restart, verify the content type appears in the list
    await expect(builder.menuLink('Members')).toBeVisible();

    // Navigate to the created content type
    await builder.menuLink('Members').click();

    // Verify the URL uses the singular name "member" in UID, not "members"
    await expect(page).toHaveURL(/content-types\/api::member\.member$/);
  });

  test('Should show error when singular and plural names are the same', async ({ page }) => {
    // This test verifies that if "Cities" is used as display name and the singular name
    // is NOT manually corrected to "city", there should be a validation error because
    // singular and plural names cannot be the same.
    const builder = new ContentTypeBuilderPage(page);
    const dialog = builder.typeDialog;

    // Create a new collection type
    await builder.startContentType('collection');
    await expect(dialog.title('Create a collection type')).toBeVisible();

    // Fill in "Cities" as display name
    await dialog.displayName.fill('Cities');

    // Singular name will be auto-generated as "cities" (just slugified, NOT singularized)
    await expect(dialog.singularId).toHaveValue('cities');

    // Plural should also be "cities"
    await expect(dialog.pluralId).toHaveValue('cities');

    // Try to continue - should be blocked due to validation error
    await dialog.continue();

    // Verify validation errors appear
    await expect(dialog.error('This value cannot be the same as the plural one')).toBeVisible();
    await expect(dialog.error('This value cannot be the same as the singular one')).toBeVisible();

    // The user should not be able to proceed without fixing this
    // Let's verify we're still on the same modal
    await expect(dialog.title('Create a collection type')).toBeVisible();

    // Now fix it by correcting the singular name to "city"
    await dialog.singularId.clear();
    await dialog.singularId.fill('city');

    // Now we should be able to continue
    await dialog.continue();

    // Verify we moved to the field addition screen
    await expect(builder.addNewFieldButton).toBeVisible();

    // Add a field
    await builder.addNewField();
    await builder.fieldDialog.pickType('Text');
    await builder.fieldDialog.name.fill('name');
    await builder.fieldDialog.finish();

    // Save the content type
    await builder.save();

    // After restart, verify the content type was created with the corrected singular name
    await expect(builder.menuLink('Cities')).toBeVisible();
    await builder.menuLink('Cities').click();

    // Verify the URL uses the corrected singular name "city" in the UID
    await expect(page).toHaveURL(/content-types\/api::city\.city$/);
  });
});
