import type { Page } from '@playwright/test';

import { BASE_SEED, expect, test } from '../../fixtures';
import { Navigation } from '../../components';
import { EditViewPage, ListViewPage } from '../../pages';
import { adminResponse } from '../../pages/responses';

import {
  connectRelationTarget,
  expectDraftRelationsDialog,
  expectNoDraftRelationsDialog,
} from './draft-relations';

/**
 * Seed product name in the base seed. Combobox options use the full name plus a Draft/Published
 * status badge.
 */
const NIKE_JERSEY_NAME = 'Nike Mens 23/24 Away Stadium Jersey';

/** Opens the UK Shop, once the Content Manager has counted its draft relations. */
const openShop = async (page: Page) => {
  const counted = adminResponse(
    page,
    'GET',
    /^\/content-manager\/single-types\/api::shop\.shop\/actions\/countDraftRelations$/
  );
  await new Navigation(page).openContentManager('Shop');
  await new EditViewPage(page).waitFor('UK Shop');
  await counted;
};

/**
 * The Shop single type's product carousel: a oneToMany products relation inside a dynamic zone
 * component.
 */
test.describe('Publish draft-relations warning — xToOne-style relations', () => {
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'shop')).toBe(true);
    await page.goto('/admin');
  });

  test('Shop product carousel warns when linking an unpublished product', async ({ page }) => {
    const entry = new EditViewPage(page);

    await openShop(page);
    await entry.toggleComponent('Product carousel - 23/24 kits');
    await connectRelationTarget(page, 'products', NIKE_JERSEY_NAME, 'draft');
    await expect(entry.saveButton).toBeEnabled();

    await expectDraftRelationsDialog(page, 'xToOne');
  });

  test('Shop product carousel does not warn when linking an already-published product', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await list.open('Products');
    await list.openEntry(NIKE_JERSEY_NAME);
    await entry.waitFor(NIKE_JERSEY_NAME);
    await entry.publishAndWait();

    await openShop(page);
    await entry.toggleComponent('Product carousel - 23/24 kits');
    await connectRelationTarget(page, 'products', NIKE_JERSEY_NAME, 'published');
    await expect(entry.saveButton).toBeEnabled();

    await expectNoDraftRelationsDialog(page);
  });
});
