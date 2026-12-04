import { BASE_SEED, expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage, localeUrl } from '../../pages';

const PRODUCTS_URL = /\/admin\/content-manager\/collection-types\/api::product\.product(\?.*)?$/;
const EDIT_URL =
  /\/admin\/content-manager\/collection-types\/api::product\.product\/[^/?]+(\?.*)?$/;
const CREATE_URL =
  /\/admin\/content-manager\/collection-types\/api::product\.product\/create(\?.*)?$/;

const JERSEY = 'Nike Mens 23/24 Away Stadium Jersey';
const NAME_ES = 'Camiseta de fuera 23/24 de Nike para hombres';

test.describe('Create and Edit Operations', () => {
  // Each test creates the same Spanish product.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'product-away-jersey')).toBe(true);
    await page.goto('/admin');
  });

  test('As a user I want to create a brand new document in the non-default locale', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    /**
     * Navigate to our products list-view
     */
    await list.open('Products');

    /**
     * Assert we're on the english locale and our document exists
     */
    await expect(list.locales).toHaveText('English (en)');
    await expect(list.row(JERSEY)).toBeVisible();

    /**
     * Swap to es locale to create a new document
     */
    await list.selectLocale('Spanish (es)');
    await expect(list.emptyState).toBeVisible();

    /**
     * So now we're going to create a document.
     */
    await list.createEntry();
    await expect(page).toHaveURL(CREATE_URL);
    await entry.waitFor('Create an entry');
    await expect(entry.locales).toHaveText('Spanish (es)');
    await expect(page).toHaveURL(localeUrl('es'));
    await entry.textField('name').fill(NAME_ES);

    /**
     * Verify the UID works as expected
     */
    await expect
      .poll(async () => {
        const requestPromise = page.waitForRequest('**/content-manager/uid/generate?locale=es');
        await entry.regenerateButton.click();
        const req = await requestPromise;
        return req.postDataJSON();
      })
      .toMatchObject({
        contentTypeUID: 'api::product.product',
        data: {
          id: '',
          isAvailable: true,
          name: NAME_ES,
          slug: 'product',
        },
        field: 'slug',
      });
    await expect(entry.textField('slug')).toHaveValue(
      'camiseta-de-fuera-23-24-de-nike-para-hombres'
    );

    /**
     * Publish the document
     */
    await entry.publishAndWait();

    /**
     * Now we'll go back to the list view to ensure the content has been updated
     */
    await list.open('Products');
    await expect(page).toHaveURL(PRODUCTS_URL);
    await expect(list.locales).toHaveText('Spanish (es)');
    await expect(list.row(NAME_ES)).toBeVisible();

    /**
     * Now we'll go back to the edit view to swap back to the en locale to ensure
     * these updates were made on a different document
     */
    await list.openEntry(NAME_ES);
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(NAME_ES);
    await entry.switchLocale('English (en)');
    await entry.waitFor('Untitled');
  });

  test('As a user I want to add a locale entry to an existing document', async ({ page }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    /**
     * Navigate to our products list-view where there will be one document already made in the `en` locale
     */
    await list.open('Products');

    /**
     * Assert we're on the english locale and our document exists
     */
    await expect(list.locales).toHaveText('English (en)');
    await expect(list.row(JERSEY)).toBeVisible();
    await list.openEntry(JERSEY);

    /**
     * Assert we're on the edit view for the document
     */
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(JERSEY);
    await entry.switchLocale('Spanish (es)');

    /**
     * Now we should be on a new document in the `es` locale
     */
    await entry.waitFor('Untitled');
    await expect(page).toHaveURL(localeUrl('es'));

    await entry.textField('name').fill(NAME_ES);

    /**
     * Verify the UID works as expected: the request of the Regenerate button carries the
     * document's id and the new name.
     */
    const regenerateBodies: Array<Record<string, unknown>> = [];
    page.on('request', (request) => {
      if (!request.url().includes('/content-manager/uid/generate?locale=es')) {
        return;
      }
      const body = request.postDataJSON();
      if (body?.data?.name === NAME_ES) {
        regenerateBodies.push(body);
      }
    });

    await expect
      .poll(async () => {
        if (regenerateBodies.length === 0) {
          await entry.regenerateButton.click();
        }
        return regenerateBodies.length;
      })
      .toBeGreaterThan(0);

    expect(regenerateBodies[0]).toMatchObject({
      contentTypeUID: 'api::product.product',
      data: {
        id: expect.any(String),
        name: NAME_ES,
        slug: 'product',
      },
      field: 'slug',
    });

    await expect(entry.textField('slug')).toHaveValue(
      'camiseta-de-fuera-23-24-de-nike-para-hombres'
    );

    /**
     * Publish the document
     */
    await entry.publishAndWait();

    /**
     * Now we'll go back to the list view to ensure the content has been updated
     */
    await list.open('Products');
    await expect(page).toHaveURL(PRODUCTS_URL);
    await expect(list.locales).toHaveText('Spanish (es)');
    await expect(list.row(NAME_ES)).toBeVisible();

    /**
     * Now we'll go back to the edit view to swap back to the en locale to ensure
     * these updates were made on the same document
     */
    await list.openEntry(NAME_ES);
    await expect(page).toHaveURL(EDIT_URL);
    await entry.waitFor(NAME_ES);
    await entry.switchLocale('English (en)');
    await entry.waitFor(JERSEY);
  });
});
