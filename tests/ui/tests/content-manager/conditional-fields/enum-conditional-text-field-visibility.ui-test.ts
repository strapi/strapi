import { expect, test } from '../../../fixtures';
import { Notifications } from '../../../components';
import { ComponentField, EditViewPage, ListViewPage } from '../../../pages';

// A saved dog's edit view: the create view navigates there after the first save.
const DOG_EDIT_URL = /\/api::dog\.dog\/(?!create)[^/?]+/;

test.describe('Conditional Fields - Enum-controlled conditional text fields and value are cleared when hidden', () => {
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('As a user I can see that enum fields control text field visibility and values are cleared when hidden', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const notifications = new Notifications(page);

    await list.open('Dog');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('name').fill('Rucola');
    await entry.selectEnum('personality', 'playful');
    await entry.textField('favoriteToy').fill('ball');

    // Verify favoriteToy field is visible
    await expect(entry.textField('favoriteToy')).toBeVisible();

    // Change enum value so that favoriteToy field should become hidden
    await entry.selectEnum('personality', 'lazy');

    // Verify favoriteToy field is hidden
    await expect(entry.textField('favoriteToy')).toBeHidden();

    // Save the content
    await entry.save();

    // Wait for save notification
    await notifications.dismiss('Saved document');
    // The first save of a new entry reloads the form on the entry's URL: a change made before that
    // would be lost.
    await expect(page).toHaveURL(DOG_EDIT_URL);
    await entry.waitFor('Rucola');

    // Switch enum value back so favoriteToy field should reappear
    await entry.selectEnum('personality', 'playful');

    // Verify favoriteToy field is visible but empty (value was cleared when hidden)
    await expect(entry.textField('favoriteToy')).toBeVisible();
    await expect(entry.textField('favoriteToy')).toHaveValue('');
    // Add a new value to favoriteToy field
    await entry.textField('favoriteToy').fill('kong');

    // Save again to verify content can be saved correctly
    await entry.save();

    // Wait for save notification
    await notifications.dismiss('Saved document');

    // Verify the saved value persists, from the server: the input still shows what was typed
    await page.reload();
    await entry.waitFor('Rucola');
    await expect(entry.textField('favoriteToy')).toHaveValue('kong');
  });

  // The legacy spec built the Link component and the article's `links` in the Content-Type
  // Builder: they are in the ui schema (the component in setup/schema/conditional-fields.ts, the
  // attribute in setup/schema/content-types.ts).
  test('As a user I can publish an entry that has some hidden required conditional fields', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await list.open('Article');
    await list.createEntry();
    await entry.waitFor('Create an entry');

    await new ComponentField(page, 'links').addEmptyEntry();
    await entry.selectEnum('target', 'New window');

    await expect(entry.textField('linkExternal')).toBeVisible();
    await expect(entry.textField('linkInternal')).toBeHidden();
    await entry.publishButton.click();

    // Shouldn't publish because linkExternal is visible and empty
    await expect(new Notifications(page).error('There are validation errors')).toBeVisible();
    await expect(entry.text('This value is required', { exact: false })).toBeVisible();

    await entry.selectEnum('target', 'Same window');
    const linkInternalInput = entry.textField('linkInternal');
    await expect(linkInternalInput).toBeVisible();
    await expect(entry.textField('linkExternal')).toBeHidden();
    await linkInternalInput.fill('/internal-link');
    // Ensure the controlled field has committed before Publish (avoids Yup seeing an empty value when the DOM already shows text)
    await expect(linkInternalInput).toHaveValue('/internal-link');
    await linkInternalInput.blur();

    await entry.publishButton.click();

    // Should publish without any errors
    await new Notifications(page).dismiss('Published document');
  });
});
