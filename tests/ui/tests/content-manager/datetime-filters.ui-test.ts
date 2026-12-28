import type { Page } from '@playwright/test';

import { accessToken, expect, test } from '../../fixtures';
import { ListFilters, ListViewPage } from '../../pages';

// A date-time filter takes a date and an optional time: a date alone matches that day, a date and
// a time match that minute, whatever the seconds and milliseconds of the stored value.
const AUTHOR_UID = 'api::author.author';
const NEW_AUTHOR = 'Roy Kent';

test.describe('Content Manager - date-time filters', () => {
  // Each test creates the author: the reset before each test removes it.
  test.use({ resetScope: 'test' });

  let createdAt: string;

  test.beforeEach(async ({ page, storageStates }) => {
    // Through the admin API, which returns the entry's createdAt.
    const created = await page.request.post(`/content-manager/collection-types/${AUTHOR_UID}`, {
      headers: { Authorization: `Bearer ${accessToken(storageStates.admin)}` },
      data: { name: NEW_AUTHOR },
    });
    expect(created.ok(), 'creating the author failed').toBeTruthy();
    ({ createdAt } = ((await created.json()) as { data: { createdAt: string } }).data);

    await page.goto('/admin');
    await new ListViewPage(page).open('Author');
  });

  // The day and the minute as the browser shows them (filters use the viewer's time zone), moved
  // by whole local days or by minutes. A local day, not 24 hours: a day can last 23 or 25 hours.
  const toLocal = (page: Page, iso: string, { days = 0, minutes = 0 } = {}) =>
    page.evaluate(
      ([value, dayOffset, minuteOffset]) => {
        const date = new Date(value);
        date.setDate(date.getDate() + dayOffset);
        date.setMinutes(date.getMinutes() + minuteOffset);
        const pad = (number: number) => String(number).padStart(2, '0');

        return {
          day: `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${date.getFullYear()}`,
          time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
        };
      },
      [iso, days, minutes] as const
    );

  const removeFilter = async (filters: ListFilters, list: ListViewPage) => {
    await filters.tag(/^createdAt /).click();
    await expect(list.cell(NEW_AUTHOR)).toBeVisible();
  };

  test('a date alone matches the whole day', async ({ page }) => {
    const list = new ListViewPage(page);
    const filters = new ListFilters(page);
    const created = await toLocal(page, createdAt);
    const dayBefore = await toLocal(page, createdAt, { days: -1 });

    await filters.addDateTime('createdAt', 'is', { day: created.day });
    // The tag shows no time
    await expect(filters.tag(/^createdAt is [^:]+$/)).toBeVisible();
    await expect(list.cell(NEW_AUTHOR)).toBeVisible();
    await removeFilter(filters, list);

    await filters.addDateTime('createdAt', 'is', { day: dayBefore.day });
    await expect(list.cell(NEW_AUTHOR)).toHaveCount(0);
    await removeFilter(filters, list);

    await filters.addDateTime('createdAt', 'is not', { day: created.day });
    await expect(list.cell(NEW_AUTHOR)).toHaveCount(0);
  });

  test('a date and a time match that minute', async ({ page }) => {
    const list = new ListViewPage(page);
    const filters = new ListFilters(page);
    const created = await toLocal(page, createdAt);
    const minuteBefore = await toLocal(page, createdAt, { minutes: -1 });

    await filters.addDateTime('createdAt', 'is', created);
    // The tag shows the time
    await expect(filters.tag(/^createdAt is .+:/)).toBeVisible();
    await expect(list.cell(NEW_AUTHOR)).toBeVisible();
    await removeFilter(filters, list);

    await filters.addDateTime('createdAt', 'is', minuteBefore);
    await expect(list.cell(NEW_AUTHOR)).toHaveCount(0);
  });
});
