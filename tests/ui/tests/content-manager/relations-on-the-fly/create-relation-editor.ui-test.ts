import { BASE_SEED, expect, logIn, test } from '../../../fixtures';
import { RelationField } from '../../../pages';

import { openWestHam } from './steps';

const ARTICLE_FIELDS = ['title', 'content', 'authors', 'slug', 'seo.title', 'seo.description'];
const AUTHOR_FIELDS = ['name', 'profile', 'articles'];

/**
 * The Author role of the legacy test app could read and update articles and authors, but not
 * create authors. The app's built-in Author role differs (it can create, and only sees its own
 * entries), so this file seeds a role with those permissions and a user in it.
 */
const relationAuthorRole = {
  name: 'Relations author',
  code: 'relations-author',
  permissions: [
    ...['read', 'update'].map((action) => ({
      action: `plugin::content-manager.explorer.${action}`,
      subject: 'api::article.article',
      properties: { fields: ARTICLE_FIELDS, locales: ['en', 'fr'] },
    })),
    ...['read', 'update'].map((action) => ({
      action: `plugin::content-manager.explorer.${action}`,
      subject: 'api::author.author',
      properties: { fields: AUTHOR_FIELDS },
    })),
  ],
};

test.describe('Relations on the fly - Create a Relation', () => {
  test.use({
    seedPlan: { ...BASE_SEED, adminRoles: [relationAuthorRole] },
    resetScope: 'test',
    role: null,
  });

  test('I want to try to create a relation as an author without the permission to do it', async ({
    browser,
    seed,
    server,
    seeded,
    unique,
  }) => {
    expect(seeded.adminRoles).toHaveLength(1);
    const credentials = { email: `${unique('author')}@tests.strapi.io`, password: 'Testing123!' };
    await seed({
      adminUsers: [
        { ...credentials, firstname: 'Relations', lastname: 'Author', roles: ['relations-author'] },
      ],
    });
    const { storageState } = await logIn(server, credentials);
    const context = await browser.newContext({ storageState });
    const page = await context.newPage();

    // Step 1. Go to the Article collection-type and open one article
    await page.goto('/admin');
    await openWestHam(page);

    // Step 2. Try to Open the create relation modal
    const authors = new RelationField(page, 'authors');
    await authors.open();
    await expect(authors.createRelationOption).toBeDisabled();
    await expect(authors.createRelationOption).toHaveAttribute('aria-disabled', 'true');

    await context.close();
  });
});
