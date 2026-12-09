import type { APIRequestContext } from '@playwright/test';

import { BASE_SEED, accessToken, expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage } from '../../pages';

interface PermissionGroup {
  controllers?: Record<string, Record<string, { enabled: boolean }>>;
}

interface UsersPermissionsRole {
  id: number;
  type: string;
  name: string;
  description: string;
  permissions: Record<string, PermissionGroup>;
}

// Critical path #19 — i18n.create-publish-fetch-per-locale (@extended)
//
// Create + publish the same document independently in three locales (en / fr / es), then assert the
// public REST delivery API honours `?locale=` — each locale returns its own entry and not the others'.
// Article is used because it is localized and has no required fields.
test.describe('i18n - create, publish and fetch per locale', { tag: ['@extended'] }, () => {
  const titles = {
    en: 'i18n locale article EN',
    fr: 'i18n locale article FR',
    es: 'i18n locale article ES',
  } as const;

  // The base seed brings the locales and the other articles the API must not return.
  test.use({ seedPlan: BASE_SEED });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.locales.map(({ code }) => code)).toEqual(['fr', 'de', 'es']);
    await page.goto('/admin');
  });

  // From the edit view, switch to another locale (creating that locale's draft), fill it, publish.
  const addAndPublishLocale = async (entry: EditViewPage, localeLabel: string, title: string) => {
    await entry.switchLocale(localeLabel);
    await entry.textField('title').fill(title);
    await entry.publishAndWait();
  };

  // Enable public `find`/`findOne` on article so the REST delivery endpoint is reachable without auth.
  const grantPublicArticleRead = async (
    request: APIRequestContext,
    headers: Record<string, string>
  ) => {
    const rolesRes = await request.get('/users-permissions/roles', { headers });
    const { roles } = (await rolesRes.json()) as { roles: UsersPermissionsRole[] };
    const publicRole = roles.find((r) => r.type === 'public');
    expect(publicRole, 'public role not found').toBeTruthy();

    const roleRes = await request.get(`/users-permissions/roles/${publicRole!.id}`, { headers });
    const { role } = (await roleRes.json()) as { role: UsersPermissionsRole };
    for (const group of Object.values(role.permissions)) {
      if (group?.controllers?.article) {
        group.controllers.article.find.enabled = true;
        group.controllers.article.findOne.enabled = true;
      }
    }
    const put = await request.put(`/users-permissions/roles/${publicRole!.id}`, {
      headers,
      data: {
        name: role.name,
        description: role.description,
        type: role.type,
        permissions: role.permissions,
      },
    });
    expect(put.ok(), 'granting public article read failed').toBeTruthy();
  };

  test('a document published per locale is returned only by the matching ?locale= query', async ({
    page,
    storageStates,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    // --- Create + publish the default (en) version ---
    await list.open('Article');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('title').fill(titles.en);
    await entry.publishAndWait();

    // --- Add + publish the fr and es versions of the same document, independently ---
    await addAndPublishLocale(entry, 'French (fr)', titles.fr);
    await addAndPublishLocale(entry, 'Spanish (es)', titles.es);

    // --- Make the content readable on the public REST API, with the Super Admin's token ---
    await grantPublicArticleRead(page.request, {
      Authorization: `Bearer ${accessToken(storageStates.admin)}`,
    });

    // --- Each ?locale= returns its own published entry and none of the others' ---
    for (const [code, title] of Object.entries(titles)) {
      const res = await page.request.get(`/api/articles?locale=${code}`);
      expect(res.status(), `GET /api/articles?locale=${code}`).toBe(200);
      const { data } = (await res.json()) as { data: Array<{ title: string }> };
      const returnedTitles = data.map((d) => d.title);

      expect(returnedTitles, `?locale=${code} should include its own entry`).toContain(title);
      for (const [otherCode, otherTitle] of Object.entries(titles)) {
        if (otherCode !== code) {
          expect(
            returnedTitles,
            `?locale=${code} must not include the ${otherCode} entry`
          ).not.toContain(otherTitle);
        }
      }
    }
  });
});
