import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage } from '../../pages';

// Helper to get date in MM/DD/YYYY format consistently
function toMMDDYYYY(date: Date) {
  // Always zero-pad month/day:
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${mm}/${dd}/${date.getFullYear()}`;
}

test.describe('Date field tests', () => {
  // The tests create matches of their own: no seed. Back to an empty database before each one.
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  /**
   * Creates a match with a date, saves it and checks the date after a reload. A date of the
   * current month is picked in the date picker, any other is typed in the field.
   */
  const createMatchWithDate = async (page: Page, value: string) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    await list.open('Match');
    await list.createEntry();
    await entry.waitFor('Create an entry');

    const date = new Date(value);
    const now = new Date();
    if (date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear()) {
      await entry.pickDate('date', date);
      await expect(entry.dateField('date')).toHaveValue(toMMDDYYYY(date));
    } else {
      await entry.dateField('date').fill(value);
      // trigger blur to ensure the date is saved correctly
      await page.keyboard.press('Tab');
    }

    await expect(entry.saveButton).toBeEnabled();
    await entry.saveAndWait();

    // validate that data has been created successfully by refreshing page and checking that each field still has the value
    await page.reload();
    await expect(entry.dateField('date')).toHaveValue(toMMDDYYYY(date));
  };

  test('should select the current date from the UI datepicker', async ({ page }) => {
    const today = new Date();
    const zeroPadded = toMMDDYYYY(today);

    await createMatchWithDate(page, zeroPadded);

    // Double-check the final input value
    await expect(new EditViewPage(page).dateField('date')).toHaveValue(zeroPadded);
  });

  test('should select a future date by directly filling the input (skipping UI clicks)', async ({
    page,
  }) => {
    const future = new Date();
    future.setFullYear(future.getFullYear() + 1); // go 1 year in the future
    const zeroPaddedFuture = toMMDDYYYY(future);

    await createMatchWithDate(page, zeroPaddedFuture);

    await expect(new EditViewPage(page).dateField('date')).toHaveValue(zeroPaddedFuture);
  });

  test('should handle an ISO-formatted date properly', async ({ page }) => {
    // Using ISO string to avoid locale/timezone parsing issues
    const isoString = '2025-01-09';

    const date = new Date(isoString);
    const zeroPaddedDate = toMMDDYYYY(date);

    await createMatchWithDate(page, zeroPaddedDate);

    await expect(new EditViewPage(page).dateField('date')).toHaveValue(zeroPaddedDate);
  });
});
