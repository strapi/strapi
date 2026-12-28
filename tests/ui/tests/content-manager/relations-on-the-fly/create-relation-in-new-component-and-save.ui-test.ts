import type { Page } from '@playwright/test';

import { BASE_SEED, expect, test } from '../../../fixtures';
import { Notifications } from '../../../components';
import { DynamicZone, EditViewPage, RelationField, RelationModal } from '../../../pages';

import { openShop, parentUpdatesDuring } from './steps';

const CAROUSEL_TITLE = 'Summer shoes';
const PRODUCT_NAME = 'Nike Zoom Kd Iv Gold C800';

/**
 * Adds a product carousel to the shop's dynamic zone and titles it. The new carousel opens
 * expanded, with its title field, and the seeded ones are collapsed: until it has a title, it has
 * the header of the seeded carousel with no title.
 */
const addTitledCarousel = async (page: Page) => {
  const zone = new DynamicZone(page, 'content');
  await zone.addComponent('Page-blocks', 'Product carousel');

  // The only expanded component: the one with a title field. Its header follows the title.
  const titleField = zone.items.getByRole('textbox', { name: 'title', exact: true });
  await titleField.pressSequentially(CAROUSEL_TITLE);
  await titleField.blur();
  await expect(titleField).toHaveValue(CAROUSEL_TITLE);

  return zone.item(`Product carousel - ${CAROUSEL_TITLE}`);
};

test.describe('Relations on the fly - Create a Relation inside a new component and Save', () => {
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'shop')).toBe(true);
    await page.goto('/admin');
  });

  test('I want to create a relation inside a new component, unsaved until the parent is saved', async ({
    page,
  }) => {
    const entry = new EditViewPage(page);
    const modal = new RelationModal(page);
    const zone = new DynamicZone(page, 'content');

    await openShop(page);
    // The base seed's shop has three components, as in `with-admin`.
    await expect(zone.items).toHaveCount(3);

    const newCarousel = await addTitledCarousel(page);
    await expect(zone.items).toHaveCount(4);
    await expect(newCarousel).toBeVisible();
    const carouselTitleInput = newCarousel.getByRole('textbox', { name: 'title', exact: true });

    await new RelationField(page, 'products', newCarousel).createRelation();
    await expect(modal.title('Create a relation')).toBeVisible();
    await expect(modal.heading('Untitled')).toBeVisible();

    const name = modal.textField('name');
    await name.fill(PRODUCT_NAME);

    // Connecting the newly created relation must never PUT the whole shop single-type to the
    // server — that would silently persist the still-unsaved new component along with it.
    const parentUpdates = await parentUpdatesDuring(
      page,
      '/content-manager/single-types/api::shop.shop',
      async () => {
        await modal.saveButton.click();
        await expect(name).toHaveValue(PRODUCT_NAME);
        await expect(modal.status('draft')).toBeVisible();
        await expect(modal.title('Edit a relation')).toBeVisible();
      }
    );
    expect(parentUpdates).toEqual([]);

    // The relation and the new component both show locally, still unsaved.
    await modal.closeButton.click();
    await expect(
      new RelationField(page, 'products', newCarousel).relation(PRODUCT_NAME)
    ).toBeVisible();
    await expect(carouselTitleInput).toHaveValue(CAROUSEL_TITLE);

    // Neither survives a reload on its own — the component and its relation are only persisted
    // once the user explicitly saves the shop entry itself.
    await page.reload();
    await entry.waitFor('UK Shop');
    await expect(zone.items).toHaveCount(3);
    await expect(newCarousel).toBeHidden();
  });

  test('I want to create a relation inside a new component, and save', async ({ page }) => {
    const entry = new EditViewPage(page);
    const modal = new RelationModal(page);

    await openShop(page);
    const persistedCarousel = await addTitledCarousel(page);
    await new RelationField(page, 'products', persistedCarousel).createRelation();
    await modal.textField('name').fill(PRODUCT_NAME);
    await modal.saveButton.click();
    await expect(modal.title('Edit a relation')).toBeVisible();
    await modal.closeButton.click();
    // The product's own `Saved document`, before the shop's (the modal covers it while open).
    await new Notifications(page).dismiss('Saved document');

    await entry.saveAndWait();

    // Check persistence from a fresh page rather than reloading this one: a second navigation of
    // the same tab aborts WebKit's renderer (`Navigation::initializeForNewWindow`), which
    // Playwright reports as "Page crashed".
    const persistedPage = await page.context().newPage();
    await persistedPage.goto(page.url());
    const persistedEntry = new EditViewPage(persistedPage);
    await persistedEntry.waitFor('UK Shop');
    const productCarouselToggle = `Product carousel - ${CAROUSEL_TITLE}`;
    await expect(
      new DynamicZone(persistedPage, 'content').item(productCarouselToggle)
    ).toBeVisible();
    await persistedEntry.toggleComponent(productCarouselToggle);
    await expect(new RelationField(persistedPage, 'products').relation(PRODUCT_NAME)).toBeVisible();
  });
});
