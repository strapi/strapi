import type { Page } from '@playwright/test';

import { expect, test } from '../../../fixtures';
import { EditViewPage, ListViewPage } from '../../../pages';

test.describe('Boolean Component - Clear Button Functionality', () => {
  // The tests create entries of their own: no seed. Back to an empty database before each one.
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  /** Opens the create view of a content type and fills its name, without saving. */
  const createEntry = async (page: Page, contentType: string, name: string) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    await list.open(contentType);
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('name').fill(name);
    return entry;
  };

  test('Clear button does NOT appear for required boolean fields', async ({ page }) => {
    const entry = await createEntry(page, 'Products', 'Boolean Clear Test Product');
    const booleanFieldContainer = entry.checkbox('isAvailable');
    const clearButton = entry.button('Clear');

    // Check that the field is required and has a default value (true)
    await expect(booleanFieldContainer).toBeChecked();

    // Clear button should NEVER be visible for required fields, even when they have values
    await expect(clearButton).not.toBeVisible();

    // Set to false and verify clear button still doesn't appear
    await booleanFieldContainer.setChecked(false);
    await expect(clearButton).not.toBeVisible();

    // Set back to true and verify clear button still doesn't appear
    await booleanFieldContainer.setChecked(true);
    await expect(clearButton).not.toBeVisible();
  });

  test('Clear button appears only when not required and value is not null', async ({ page }) => {
    const entry = await createEntry(page, 'Cat', 'Boolean Clear Test Cat');
    const booleanFieldContainer = entry.checkbox('likesDogs');
    const clearButton = entry.button('Clear');
    await booleanFieldContainer.check();
    await expect(clearButton).toBeVisible();
    // Set to true
    await booleanFieldContainer.setChecked(true);
    await expect(clearButton).toBeVisible();
    // Set to false
    await booleanFieldContainer.setChecked(false);
    await expect(clearButton).toBeVisible();
    // Clear to null
    await clearButton.click();
    await expect(clearButton).not.toBeVisible();
  });

  test('Clear button sets value to null and persists after save', async ({ page }) => {
    const entry = await createEntry(page, 'Cat', 'Boolean Clear Persist Cat');
    const booleanFieldContainer = entry.checkbox('likesDogs');
    const clearButton = entry.button('Clear');
    await booleanFieldContainer.check();
    // Set to true
    await booleanFieldContainer.setChecked(true);
    await expect(clearButton).toBeVisible();
    await expect(booleanFieldContainer).toBeChecked();
    // Clear to null
    await clearButton.click();
    await expect(booleanFieldContainer).not.toBeChecked();
    // Save and reload
    await entry.saveAndWait();
    await page.reload();
    const list = new ListViewPage(page);
    await list.open('Cat');
    await list.openEntry('Boolean Clear Persist Cat');
    await expect(booleanFieldContainer).not.toBeChecked();
    await expect(clearButton).not.toBeVisible();
  });
});
