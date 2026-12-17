import type { Locator, Page } from '@playwright/test';

import { BASE_SEED, BASE_SHOP, expect, test } from '../../fixtures';
import { Navigation } from '../../components';
import { EditViewPage, ListViewPage, RelationField } from '../../pages';

// Relations UI - global management smoke (@extended)
//
// Existing relation specs only cover "create on the fly" (making a brand-new related entry inline).
// This covers the everyday workflow of managing relations to EXISTING entries through the edit view:
// observe a seeded relation, connect another, persist across reload, see the inverse side, and remove
// — on a bidirectional many-to-many (Article.authors <-> Author.articles).
//
// The base seed already links the "West Ham" article to "Coach Beard"; "Ted Lasso" is not
// linked, so the test connects it and later removes it again.
const ARTICLE = 'West Ham post match analysis';
const SEEDED_AUTHOR = 'Coach Beard';
const ADDED_AUTHOR = 'Ted Lasso';
const INITIAL_PRODUCT_ORDER = ['First product', 'Second product', 'Third product'];
const UPDATED_PRODUCT_ORDER = [
  'Third product',
  'Second product',
  'Fourth product',
  'Fifth product',
];
const CAROUSEL = 'Product carousel - 23/24 kits';

const productRef = (name: string) => `relations-${name.toLowerCase().replaceAll(' ', '-')}`;

/** The published products the dynamic-zone tests link, on top of the base seed. */
const PUBLISHED_PRODUCTS = [...INITIAL_PRODUCT_ORDER, 'Fourth product', 'Fifth product'].map(
  (name) => ({
    uid: 'api::product.product',
    ref: productRef(name),
    locale: 'en',
    status: 'published' as const,
    data: { name, slug: productRef(name) },
  })
);

/**
 * The base seed with the UK Shop published and INITIAL_PRODUCT_ORDER linked in its CAROUSEL, as
 * the UI leaves it after linking them, saving and publishing. The shop comes after the products:
 * an entry can only refer to the entries before it.
 */
const SEED_WITH_LINKED_PRODUCTS = {
  ...BASE_SEED,
  entries: [
    ...BASE_SEED.entries.filter((entry) => entry !== BASE_SHOP),
    ...PUBLISHED_PRODUCTS,
    {
      ...BASE_SHOP,
      status: 'published' as const,
      data: {
        ...BASE_SHOP.data,
        content: BASE_SHOP.data.content.map((block) =>
          block.title === '23/24 kits'
            ? {
                ...block,
                products: INITIAL_PRODUCT_ORDER.map((name) => ({ $ref: productRef(name) })),
              }
            : block
        ),
      },
    },
  ],
};

/**
 * Links a published product and waits for its row: a drag that starts before the row shows
 * reorders the list without it, and the product is lost.
 */
const connectProduct = async (products: RelationField, name: string) => {
  await products.connect(name, 'published');
  await expect(products.relation(name)).toBeVisible();
};

/** The rows of the relation field, in order: each holds its entry's title. */
const expectRelationOrder = async (field: RelationField, names: string[]) => {
  await expect(field.relationItems).toHaveText(names.map((name) => new RegExp(name)));
};

test.describe('Relations UI - manage relations to existing entries', { tag: ['@extended'] }, () => {
  test.use({
    seedPlan: { ...BASE_SEED, entries: [...BASE_SEED.entries, ...PUBLISHED_PRODUCTS] },
    resetScope: 'test',
  });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'article-west-ham')).toBe(true);
    await page.goto('/admin');
  });

  const openArticle = async (page: Page) => {
    const list = new ListViewPage(page);
    await list.open('Article');
    await list.openEntry(ARTICLE);
    await new EditViewPage(page).waitFor(ARTICLE);
  };

  test('keeps status badges visible when a relation option has a long name', async ({
    page,
    seed,
  }) => {
    const suffix = 'Harbor desk';
    const longName = `${'Northern Regional Communications Office '.repeat(5)}${suffix}`;
    await seed({ entries: [{ uid: 'api::author.author', data: { name: longName } }] });

    await openArticle(page);
    const authors = new RelationField(page, 'authors');
    await authors.open();
    const longOption = authors.optionContent(longName);
    const shortOption = authors.optionContent(ADDED_AUTHOR);
    for (const { label, icon, status } of [longOption, shortOption]) {
      await expect(status).toHaveAccessibleName('draft');
      for (const item of [label, icon, status]) {
        await expect(item).toBeVisible();
        await expect(item).toBeInViewport({ ratio: 1 });
      }
    }

    const iconWidth = (icon: Locator) =>
      icon.evaluate((element) => element.getBoundingClientRect().width);
    expect(await iconWidth(longOption.icon)).toBe(await iconWidth(shortOption.icon));

    await authors.combobox.fill(suffix);
    await expect(authors.option(ADDED_AUTHOR)).toHaveCount(0);
    await authors.option(longName).click();
    await expect(authors.relation(longName)).toBeVisible();
  });

  test('connect, persist, reflect on the inverse side, and remove a many-to-many relation', async ({
    page,
  }) => {
    const entry = new EditViewPage(page);
    const list = new ListViewPage(page);
    const authors = new RelationField(page, 'authors');

    await openArticle(page);

    // Baseline: the seed already links one author. Connected relations render as buttons.
    await expect(authors.relation(SEEDED_AUTHOR)).toBeVisible();

    // 1. Connect a second existing author. Options are labelled "<name> <status>", so match by
    //    the name only.
    await authors.connect(ADDED_AUTHOR);
    await expect(authors.relation(ADDED_AUTHOR)).toBeVisible();

    // 2. Save.
    await entry.saveAndWait();

    // 3. Inverse side: the added author now lists the article — this only reflects once the
    //    relation is persisted, so it also proves the save stuck.
    await list.open('Author');
    await list.openEntry(ADDED_AUTHOR);
    await entry.waitFor(ADDED_AUTHOR);
    await expect(new RelationField(page, 'articles').relation(ARTICLE)).toBeVisible();

    // 4. Re-open the article from scratch (fresh fetch) — both relations persisted — then remove
    //    the added one. (Re-navigation rather than page.reload(), which crashes webkit here.)
    await openArticle(page);
    await expect(authors.relation(SEEDED_AUTHOR)).toBeVisible();
    await expect(authors.relation(ADDED_AUTHOR)).toBeVisible();
    await authors.remove(ADDED_AUTHOR);
    await entry.saveAndWait();

    // 5. Re-open again — the removal persisted: the seeded author remains, the added one is gone.
    await openArticle(page);
    await expect(authors.relation(SEEDED_AUTHOR)).toBeVisible();
    await expect(authors.relation(ADDED_AUTHOR)).toHaveCount(0);
  });

  test('keeps the order of relations linked in a dynamic-zone component after save, publish and reload', async ({
    page,
  }) => {
    const entry = new EditViewPage(page);
    const products = new RelationField(page, 'products');

    await new Navigation(page).openContentManager('Shop');
    await entry.waitFor('UK Shop');
    await entry.toggleComponent(CAROUSEL);

    for (const name of INITIAL_PRODUCT_ORDER) {
      await connectProduct(products, name);
    }

    await entry.saveAndWait();
    await entry.publishAndWait();

    await page.reload();
    await entry.waitFor('UK Shop');
    await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
    await entry.toggleComponent(CAROUSEL);
    await expectRelationOrder(products, INITIAL_PRODUCT_ORDER);
  });

  test.describe('with products already linked in the component', () => {
    test.use({ seedPlan: SEED_WITH_LINKED_PRODUCTS });

    test('preserves newly added relation order in a dynamic-zone component after save and publish', async ({
      page,
    }) => {
      const entry = new EditViewPage(page);
      const products = new RelationField(page, 'products');

      await new Navigation(page).openContentManager('Shop');
      await entry.waitFor('UK Shop');
      await entry.toggleComponent(CAROUSEL);
      await expectRelationOrder(products, INITIAL_PRODUCT_ORDER);

      await products.remove('First product');
      await connectProduct(products, 'Fourth product');
      await connectProduct(products, 'Fifth product');
      await products.moveUp('Third product');
      await expectRelationOrder(products, UPDATED_PRODUCT_ORDER);

      await entry.saveAndWait();
      await expectRelationOrder(products, UPDATED_PRODUCT_ORDER);
      await expect(products.relation('First product')).toHaveCount(0);

      await entry.publishAndWait();
      await entry.tab('Published').click();
      await entry.toggleComponent(CAROUSEL);
      await expectRelationOrder(products, UPDATED_PRODUCT_ORDER);
      await expect(products.relation('First product')).toHaveCount(0);
    });
  });
});
