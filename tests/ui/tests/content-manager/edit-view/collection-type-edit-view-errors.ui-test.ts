import type { AdminPermission } from '@strapi/tests-shared';

import { accessToken, expect, logIn, test } from '../../../fixtures';
import { ComponentField, EditViewPage, ListViewPage } from '../../../pages';
import { Notifications } from '../../../components';

const PRODUCT_UID = 'api::product.product';

test.describe('Edit View', () => {
  // Each test creates entries of its own: back to an empty database before each one.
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
        new Notifications(page).error(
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

      // A `unique` email: a database reset doesn't clear its login rate limit.
      const credentials = { email: `${unique('editor')}@tests.strapi.io`, password: 'Testing123!' };
      await seed({
        adminRoles: [{ name: 'Product editor', code: 'product-editor', permissions }],
        adminUsers: [
          { ...credentials, firstname: 'Product', lastname: 'Editor', roles: ['product-editor'] },
        ],
        // A draft with its slug only: its required `name` is empty.
        entries: [{ uid: PRODUCT_UID, locale: 'en', data: { slug } }],
      });

      const { storageState } = await logIn(server, credentials);
      const context = await browser.newContext({ storageState });
      try {
        const editorPage = await context.newPage();
        await editorPage.goto('/admin');

        const list = new ListViewPage(editorPage);
        await list.open('Products');
        await list.openEntry(slug);
        await new EditViewPage(editorPage).publishButton.click();

        await expect(
          new Notifications(editorPage).error(
            'Your current permissions prevent access to certain required fields. Please request access from an administrator to proceed.'
          )
        ).toBeVisible();
      } finally {
        await context.close();
      }
    });
  });
});
