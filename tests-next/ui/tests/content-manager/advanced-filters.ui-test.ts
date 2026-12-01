import type { APIRequestContext } from '@playwright/test';

import { accessToken, BASE_SEED, expect, test } from '../../fixtures';
import { ListFilters, ListViewPage } from '../../pages';

// Critical path #21 — cm.advanced-filters (@extended)
//
// For a representative set of operators on a text field, assert the list-view filter UI and a direct
// API query with the equivalent filter return the same set of rows.
//
// Uses Author: non-localized (no locale confound) with three distinct seeded names — Ted Lasso,
// Coach Beard, Led Tasso. The API side uses the admin content-manager endpoint (the same data source
// the list view reads), so the comparison validates that the filter UI builds a query whose result
// set matches the API's.
const AUTHOR_UID = 'api::author.author';

const cases = [
  {
    operatorLabel: 'contains',
    query: 'filters[name][$contains]=Lasso',
    value: 'Lasso',
    expected: ['Ted Lasso'],
  },
  {
    operatorLabel: 'is',
    query: `filters[name][$eq]=${encodeURIComponent('Coach Beard')}`,
    value: 'Coach Beard',
    expected: ['Coach Beard'],
  },
  {
    operatorLabel: 'is not',
    query: `filters[name][$ne]=${encodeURIComponent('Ted Lasso')}`,
    value: 'Ted Lasso',
    expected: ['Coach Beard', 'Led Tasso'],
  },
] as const;

const ALL_AUTHORS = ['Ted Lasso', 'Coach Beard', 'Led Tasso'];

test.describe('Content Manager - advanced filters', { tag: ['@extended'] }, () => {
  // The authors of the base seed. The test only reads them.
  test.use({ seedPlan: BASE_SEED });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ uid }) => uid === AUTHOR_UID)).toBe(true);
    await page.goto('/admin');
  });

  const apiFilterNames = async (
    request: APIRequestContext,
    headers: Record<string, string>,
    query: string
  ) => {
    const res = await request.get(`/content-manager/collection-types/${AUTHOR_UID}?${query}`, {
      headers,
    });
    expect(res.ok(), `admin CM query failed: ${query}`).toBeTruthy();
    const { results } = (await res.json()) as { results: Array<{ name: string }> };
    return results.map((r) => r.name).sort();
  };

  test('list-view filters and the API return the same rows for each operator', async ({
    page,
    storageStates,
  }) => {
    const list = new ListViewPage(page);
    const filters = new ListFilters(page);
    // The Super Admin's token, from its storage state
    const adminHeaders = { Authorization: `Bearer ${accessToken(storageStates.admin)}` };

    // Sanity: all three authors are present before filtering.
    await list.open('Author');
    for (const name of ALL_AUTHORS) {
      await expect(list.cell(name)).toBeVisible();
    }

    for (const { operatorLabel, query, value, expected } of cases) {
      await test.step(`name ${operatorLabel} "${value}"`, async () => {
        await filters.addText('name', value, operatorLabel);

        // The filter is applied — its tag is shown.
        const tag = filters.tag(`name ${operatorLabel} ${value}`);
        await expect(tag).toBeVisible();

        // UI: exactly the expected rows are shown.
        for (const name of ALL_AUTHORS) {
          const cell = list.cell(name);
          if ((expected as readonly string[]).includes(name)) {
            await expect(cell, `${name} should be visible`).toBeVisible();
          } else {
            await expect(cell, `${name} should be filtered out`).toHaveCount(0);
          }
        }

        // API: the equivalent query returns the same set of rows.
        const apiNames = await apiFilterNames(page.request, adminHeaders, query);
        expect(apiNames, `API rows for "${operatorLabel}"`).toEqual([...expected].sort());

        // Remove the filter tag so the next case starts from an unfiltered list.
        // (The CM persists the list query, so navigating wouldn't clear it.)
        await tag.click();
        await expect(tag).toHaveCount(0);
        await expect(list.cell('Ted Lasso')).toBeVisible();
      });
    }
  });
});
