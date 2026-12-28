import { BASE_SEED, expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage } from '../../pages';

const PRODUCT_EDIT_URL = /\/admin\/content-manager\/collection-types\/api::product\.product\/[^/]+/;
const PRODUCTS = 'Products';

type TestFunction = typeof test | typeof test.fixme;

function createSearchTest(testFunction: TestFunction, description: string, searchTerm: string) {
  testFunction(description, async ({ page }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    // Create document
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('name').fill(searchTerm);
    await entry.save();
    await expect(page).toHaveURL(PRODUCT_EDIT_URL);
    await expect(entry.notification('Saved document')).toBeVisible();
    await entry.back();
    await expect(list.heading(PRODUCTS)).toBeVisible();

    // Search
    await list.search(PRODUCTS, searchTerm);

    // Assert
    await expect(list.row(searchTerm)).toBeVisible();

    // Note that there is already an item in there, so if search didn't filter this would be 3 or more
    await expect(list.rows).toHaveCount(2);
  });
}

test.describe('Search', () => {
  // The products of the base seed, back before each test: a test creates one.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ uid }) => uid === 'api::product.product')).toBe(true);
    await page.goto('/admin');
    await new ListViewPage(page).open(PRODUCTS);
  });

  // TODO: Test clearing the search box

  // The testFn is necessary so that we can skip tests
  const testCases: Array<{ testFn: TestFunction; description: string; searchTerm: string }> = [
    // TODO: Test extremely long search string
    { testFn: test, description: 'ASCII (no spaces)', searchTerm: 'TestMe' },
    { testFn: test.fixme, description: 'ASCII (spaces)', searchTerm: 'Product 2' },
    { testFn: test.fixme, description: 'extended ASCII', searchTerm: 'Café' },
    { testFn: test.fixme, description: 'Unicode', searchTerm: '商品' },
    { testFn: test.fixme, description: 'emojis', searchTerm: '🎉🎉🎉' },
    { testFn: test.fixme, description: 'Special characters', searchTerm: 'Product & = + # Test' },
    { testFn: test.fixme, description: 'Mixed encoding', searchTerm: '商品 🎉 Café & # 1' },
  ];

  testCases.forEach(({ testFn, description, searchTerm }) => {
    createSearchTest(testFn, description, searchTerm);
  });
});
