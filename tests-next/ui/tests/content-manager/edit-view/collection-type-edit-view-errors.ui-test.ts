import type { AdminPermission } from '@strapi/tests-shared';

import { accessToken, expect, logIn, test } from '../../../fixtures';
import { ComponentField, EditViewPage, ListViewPage } from '../../../pages';

const PRODUCT_UID = 'api::product.product';

test.describe('Edit View', () => {
  // Each test creates an entry with a fixed title or slug: back to an empty database before each.
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test.describe('Collection Type - Errors', () => {
    test('as a user I should see an error when trying to publish a document with a required component that is not filled in', async ({
      page,
    }) => {
      const list = new ListViewPage(page);
      const entry = new EditViewPage(page);

      await list.open('Match');
      await list.createEntry();

      await entry.textField('opponent').fill('Test');
      // on a collection type the placeholder offers an empty entry or a copy of an existing one
      await new ComponentField(page, 'lineup').addEmptyEntry();
      await entry.publishButton.click();

      await expect(
        entry.errorNotification(
          'There are validation errors in your document. Please fix them before saving.'
        )
      ).toBeVisible();
    });

    test('as a user without read permission for a required field, I should see an error when trying to publish', async ({
      browser,
      page,
      seed,
      server,
      storageStates,
      unique,
    }) => {
      const slug = 'product-for-required-test';
      // The legacy test took the Read permission of `name` away from the built-in Editor role in
      // Settings, then logged in as the editor. A role of its own, with the Editor's Product
      // permissions but that one, leaves the Editor role the other files log in with as it is.
      const headers = { Authorization: `Bearer ${accessToken(storageStates.admin)}` };
      const roles = await page.request.get('/admin/roles', { headers });
      const editor = (await roles.json()).data.find(
        ({ code }: { code: string }) => code === 'strapi-editor'
      );
      const editorPermissions = await page.request.get(`/admin/roles/${editor.id}/permissions`, {
        headers,
      });
      const permissions = ((await editorPermissions.json()).data as AdminPermission[])
        .filter(({ subject }) => subject === PRODUCT_UID)
        .map(({ action, subject, properties, conditions }) =>
          action === 'plugin::content-manager.explorer.read'
            ? {
                action,
                subject,
                conditions,
                properties: {
                  ...properties,
                  fields: ((properties?.fields ?? []) as string[]).filter(
                    (field) => field !== 'name'
                  ),
                },
              }
            : { action, subject, properties, conditions }
        );
      expect(permissions.map(({ action }) => action)).toContain(
        'plugin::content-manager.explorer.publish'
      );

      // `unique`: the role name and code are new on every run of the test (the admin rejects a
      // duplicate name), and each email has its own login rate limit.
      const roleName = unique('Product editor');
      const roleCode = roleName.toLowerCase().replace(/\s+/g, '-');
      const credentials = { email: `${unique('editor')}@tests.strapi.io`, password: 'Testing123!' };
      await seed({
        adminRoles: [{ name: roleName, code: roleCode, permissions }],
        adminUsers: [
          { ...credentials, firstname: 'Product', lastname: 'Editor', roles: [roleCode] },
        ],
        // The draft the Super Admin saved with its slug only.
        entries: [{ uid: PRODUCT_UID, locale: 'en', data: { slug } }],
      });

      // As the user without read permission for the name field, try to publish the entry
      const { storageState } = await logIn(server, credentials);
      const context = await browser.newContext({ storageState });
      const editorPage = await context.newPage();
      await editorPage.goto('/admin');

      const list = new ListViewPage(editorPage);
      await list.open('Products');
      await list.openEntry(slug);
      const entry = new EditViewPage(editorPage);
      await entry.publishButton.click();

      await expect(
        entry.errorNotification(
          'Your current permissions prevent access to certain required fields. Please request access from an administrator to proceed.'
        )
      ).toBeVisible();
      await context.close();
    });
  });
});
