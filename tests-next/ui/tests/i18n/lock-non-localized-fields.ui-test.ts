import { BASE_SEED, expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage } from '../../pages';

const EDIT_URL =
  /\/admin\/content-manager\/collection-types\/api::product\.product\/[^/?]+(\?.*)?$/;

const JERSEY = 'Nike Mens 23/24 Away Stadium Jersey';
const JERSEY_ES = 'Camiseta Nike Masculina 23/24';

/**
 * Regression for https://github.com/strapi/strapi/issues/27182 / PR #27184
 *
 * Non-localized (shared) fields must be read-only on secondary locales, with a
 * lock tooltip pointing editors at the default locale. Localized fields,
 * relations, and uids stay editable per locale.
 */
test.describe('Lock non-localized fields on secondary locales', () => {
  test.use({ seedPlan: BASE_SEED });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'product-away-jersey')).toBe(true);
    await page.goto('/admin');
  });

  test('As a user I want shared fields locked on secondary locales and editable on the default locale', async ({
    page,
  }) => {
    // A long scenario: about 20 s on Chromium and 35 s on WebKit in CI, past the 30 s default. The
    // legacy suite gave it 90 s.
    test.slow();

    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await list.open('Products');
    await expect(list.row(JERSEY)).toBeVisible();
    await list.openEntry(JERSEY);
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(JERSEY);

    const isAvailable = entry.checkbox('isAvailable');
    const nameField = entry.textFieldAt('name');
    const slugField = entry.textField('slug');
    const countries = entry.relationField('countries');
    const addVariation = entry.button('Add an entry');
    const addDynamicZoneComponent = entry.button('Add a component to variationBlocks');
    const variationNames = ['Small', 'Medium', 'Large'];

    // Default locale: shared scalar and nested fields editable; localized + relation fields editable
    await expect(isAvailable).not.toBeDisabled();
    await expect(isAvailable).toBeChecked();
    await expect(nameField).not.toBeDisabled();
    await expect(slugField).not.toBeDisabled();
    await expect(countries).not.toBeDisabled();
    await expect(entry.text('variations (3)')).toBeVisible();
    await expect(addVariation).not.toBeDisabled();

    // Add a shared dynamic-zone component so create-locale exercises nested morph populate.
    // On a collection type the tile opens a menu: empty component or copy of an existing one.
    await entry.addEmptyComponent('variationBlocks', 'Product', 'variations');
    const sharedDzName = entry.textFieldAt('variationBlocks.0.name');
    // Inherited dynamic-zone items have an id, so the accordion starts collapsed and
    // the nested inputs are not mounted until it is opened.
    const openSharedDynamicZone = async () => {
      if ((await sharedDzName.count()) > 0) {
        return;
      }

      await entry.toggleComponent(/^variations(?: - |$)/);
    };
    await sharedDzName.fill('Shared DZ variation');
    await entry.saveAndWait();

    // Regression of #24890 / Mathilde review on #27184: shared fields must NOT show
    // a Globe / "common to all locales" icon on the default locale.
    await expect(entry.sharedFieldText).toHaveCount(0);
    await expect(entry.editSharedFieldsButton).toHaveCount(0);

    // Create a Spanish translation
    await entry.switchLocale('Spanish (es)');
    await entry.waitFor('Untitled');

    // Shared field is prefilled from the default locale and locked
    await expect(isAvailable).toBeChecked();
    await expect(isAvailable).toBeDisabled();
    await expect(nameField).not.toBeDisabled();
    await expect(slugField).not.toBeDisabled();
    await expect(countries).not.toBeDisabled();

    await expect(entry.text('variations (3)')).toBeVisible();
    await expect(addVariation).toBeDisabled();
    await openSharedDynamicZone();
    await expect(sharedDzName).toHaveValue('Shared DZ variation');
    await expect(sharedDzName).toBeDisabled();
    await expect(addDynamicZoneComponent).toBeDisabled();
    const sharedDzComponent = entry.dynamicZoneItem(sharedDzName);
    await expect(sharedDzComponent).toBeVisible();
    // No lock on the fields of a shared component: the component itself is shared.
    await expect(sharedDzComponent.filter({ has: entry.sharedFieldText })).toHaveCount(0);

    for (const [index, name] of variationNames.entries()) {
      await entry.button(name).click();
      const nestedName = entry.textFieldAt(`variations.${index}.name`);
      await expect(nestedName).toHaveValue(name);
      await expect(nestedName).toBeDisabled();
    }

    for (const action of ['Delete', 'Drag']) {
      await expect(entry.button(action)).toHaveCount(3);
      await expect(entry.button(action, { disabled: true })).toHaveCount(3);
    }

    // Lock tooltip explains how to edit the shared value
    const isAvailableLock = entry.sharedFieldLock('isAvailable');
    await isAvailableLock.hover();
    await expect(
      entry.tooltip('This value is common to all locales. Edit it in the default locale.')
    ).toBeVisible();

    // Canceling the unlock warning leaves shared fields locked
    await entry.editSharedFieldsButton.click();
    await expect(entry.editSharedFieldsDialog).toBeVisible();
    await expect(
      entry.editSharedFieldsDialog.getByText(/Saving changes will update English \(en\)/i)
    ).toBeVisible();
    await entry.button('No, cancel').click();
    await expect(isAvailable).toBeDisabled();

    // Accepting the warning unlocks shared fields for this locale until the editor leaves
    await entry.editSharedFieldsButton.click();
    await entry.button('Yes, edit shared fields').click();
    await expect(isAvailable).not.toBeDisabled();
    await isAvailableLock.hover();
    await expect(
      entry.tooltip('This value is common to all locales. Saving will update every locale.')
    ).toBeVisible();

    // Re-locking discards unsaved shared-field edits
    await isAvailable.uncheck();
    await expect(isAvailable).not.toBeChecked();
    await entry.keepSharedFieldsLockedButton.click();
    await expect(isAvailable).toBeDisabled();
    await expect(isAvailable).toBeChecked();

    // Saving only the localized field must not wipe the default-locale shared value
    await nameField.fill(JERSEY_ES);
    await entry.saveAndWait();
    await entry.waitFor(JERSEY_ES);
    await expect(isAvailable).toBeDisabled();
    await expect(isAvailable).toBeChecked();

    // Back on the default locale: shared field still editable and unchanged
    await entry.switchLocale('English (en)');
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(JERSEY);
    await expect(isAvailable).not.toBeDisabled();
    await expect(isAvailable).toBeChecked();
    await expect(entry.text('variations (3)')).toBeVisible();
    await expect(addVariation).not.toBeDisabled();
    for (const name of variationNames) {
      await expect(entry.button(name)).toBeVisible();
    }
    await openSharedDynamicZone();
    await expect(sharedDzName).toHaveValue('Shared DZ variation');
    await expect(sharedDzName).not.toBeDisabled();

    // Editing the shared field on the default locale syncs to the secondary locale
    await isAvailable.uncheck();
    await entry.saveAndWait();

    await entry.switchLocale('Spanish (es)');
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(JERSEY_ES);
    await expect(isAvailable).toBeDisabled();
    await expect(isAvailable).not.toBeChecked();

    // Saving an unlocked shared field on a secondary locale updates the default locale
    await entry.editSharedFieldsButton.click();
    await entry.button('Yes, edit shared fields').click();
    await isAvailable.check();
    await entry.saveAndWait();
    await expect(isAvailable).toBeChecked();
    await expect(isAvailable).not.toBeDisabled();

    await entry.switchLocale('English (en)');
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(JERSEY);
    await expect(isAvailable).toBeChecked();
  });
});
