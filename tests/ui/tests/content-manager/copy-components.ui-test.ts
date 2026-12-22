import type { APIRequestContext, Page } from '@playwright/test';

import { accessToken, expect, test } from '../../fixtures';
import {
  ComponentField,
  CopyComponentDialog,
  DynamicZone,
  EditViewPage,
  ListViewPage,
} from '../../pages';
import { Notifications } from '../../components';

/**
 * The UI of the copy (menus, modal, selection, badges) is covered by the front tests, which mock
 * the API. These tests cover what only a real server can prove: the copies are saved as new
 * components of the target, relations included, and the source is left untouched.
 *
 * The entries to copy from are seeded through the admin API, as the Super Admin: a component of
 * `complex` points to that admin user.
 */

const PRODUCT_UID = 'api::product.product';
const COMPLEX_UID = 'api::complex.complex';

const SOURCE_PRODUCT = 'Copy source product';
const TARGET_PRODUCT = 'Copy target product';
const VARIATION_NAME = 'Large';
const VARIATION_PRICE = '42';

const SOURCE_COMPLEX = 'Copy source complex';
const TARGET_COMPLEX = 'Copy target complex';
const BLOCK_TEXT = 'Copied block';

const REPLACE_SOURCE = 'Replace source complex';
const REPLACE_TARGET = 'Replace target complex';

type AdminSession = { headers: Record<string, string>; user: { id: number } };

const getAdminSession = async (
  request: APIRequestContext,
  token: string
): Promise<AdminSession> => {
  const headers = { Authorization: `Bearer ${token}` };
  const response = await request.get('/admin/users/me', { headers });
  expect(response.ok(), `reading the Super Admin failed: ${await response.text()}`).toBeTruthy();
  return { headers, user: (await response.json()).data };
};

const seedEntry = async (
  request: APIRequestContext,
  headers: Record<string, string>,
  uid: string,
  data: Record<string, unknown>
) => {
  const response = await request.post(`/content-manager/collection-types/${uid}`, {
    headers,
    data,
  });
  expect(response.ok(), `seeding ${uid} failed: ${await response.text()}`).toBeTruthy();
};

/**
 * Creates and saves an entry with only its text field filled: copying into a saved entry goes
 * through the update of its components, which refuses components that belong to another entry.
 */
const createTarget = async (page: Page, contentType: string, field: string, value: string) => {
  const list = new ListViewPage(page);
  const entry = new EditViewPage(page);
  await list.open(contentType);
  await list.createEntry();
  await entry.waitFor('Create an entry');
  await entry.textField(field).fill(value);
  await entry.saveAndWait();
};

test.describe('Copy components from existing entries', () => {
  // Each test seeds the entries it copies: back to an empty database before each one.
  test.use({ resetScope: 'test' });

  let session: AdminSession;

  test.beforeEach(async ({ page, storageStates }) => {
    session = await getAdminSession(page.request, accessToken(storageStates.admin));
    await page.goto('/admin');
  });

  test('As a user I want to copy the components of another entry into a repeatable component and save them as my own', async ({
    page,
  }) => {
    const entry = new EditViewPage(page);
    await seedEntry(page.request, session.headers, PRODUCT_UID, {
      name: SOURCE_PRODUCT,
      slug: 'copy-source-product',
      isAvailable: true,
      variations: [{ name: VARIATION_NAME, price: Number(VARIATION_PRICE) }],
    });

    await createTarget(page, 'Products', 'name', TARGET_PRODUCT);

    await new ComponentField(page, 'variations').useExistingContent();

    const modal = new CopyComponentDialog(page, 'Copy existing variations');
    await modal.pickEntry(SOURCE_PRODUCT);
    await expect(modal.component(VARIATION_NAME)).toBeChecked();
    await modal.useContent();
    await new Notifications(page).dismiss(`1 entry copied from ${SOURCE_PRODUCT}`);

    await entry.saveAndWait();

    /**
     * The copy is saved with the target.
     */
    await page.reload();
    await entry.button(VARIATION_NAME).click();
    await expect(entry.textField('price')).toHaveValue(VARIATION_PRICE);

    /**
     * The source keeps its own variation.
     */
    const list = new ListViewPage(page);
    await list.open('Products');
    await list.openEntry(SOURCE_PRODUCT);
    await entry.button(VARIATION_NAME).click();
    await expect(entry.textField('price')).toHaveValue(VARIATION_PRICE);
  });

  test('As a user I want to copy a dynamic zone component along with its relations', async ({
    page,
  }) => {
    const { headers, user } = session;
    await seedEntry(page.request, headers, COMPLEX_UID, {
      required: SOURCE_COMPLEX,
      shorttext: SOURCE_COMPLEX,
      dynamic_zone: [
        {
          __component: 'component-category.component',
          shorttext: BLOCK_TEXT,
          user: { connect: [{ id: user.id }] },
        },
      ],
    });

    await createTarget(page, 'Complex Content', 'required', TARGET_COMPLEX);

    const dynamicZone = new DynamicZone(page, 'dynamic_zone');
    await dynamicZone.useExistingComponent('Component-category', 'component');

    const modal = new CopyComponentDialog(page, 'Copy existing component');
    await modal.pickEntry(SOURCE_COMPLEX);
    await modal.useContent();
    // the component of `complex.dynamic_zone` is named "component"
    await new Notifications(page).dismiss(`1 component component copied from ${SOURCE_COMPLEX}`);

    const entry = new EditViewPage(page);
    await entry.saveAndWait();

    /**
     * The block is saved with the target, and so is its relation.
     */
    await page.reload();
    // The document response arrives quickly, but rendering the large Complex form can take
    // longer than the default expect timeout on CI WebKit. Wait for the saved entry's own
    // field first, which proves the reload actually loaded it.
    await expect(entry.textField('required')).toHaveValue(TARGET_COMPLEX, { timeout: 15_000 });
    await expect(dynamicZone.item(`component - ${BLOCK_TEXT}`)).toBeVisible();

    /**
     * The relation isn't in the form until the component is opened: the values are read through
     * the endpoints the edit view uses.
     */
    const targetResponse = await page.request.get(
      `/content-manager/collection-types/${COMPLEX_UID}/${entry.documentId()}?locale=en`,
      { headers }
    );
    const [block] = (await targetResponse.json()).data.dynamic_zone;
    expect(block).toMatchObject({
      __component: 'component-category.component',
      shorttext: BLOCK_TEXT,
    });

    const relationResponse = await page.request.get(
      `/content-manager/relations/component-category.component/${block.id}/user?locale=en`,
      { headers }
    );
    expect((await relationResponse.json()).results).toEqual([
      expect.objectContaining({ id: user.id }),
    ]);
  });

  test('As a user I want to replace the content of a saved component and lose what it held', async ({
    page,
  }) => {
    const { headers, user } = session;
    await seedEntry(page.request, headers, COMPLEX_UID, {
      required: REPLACE_SOURCE,
      shorttext: REPLACE_SOURCE,
      component_single: { shorttext: BLOCK_TEXT },
    });
    // The saved component holds a relation, the copied one holds none. The server doesn't count
    // the relations to admin users, so the field reads as blank and offers "Use existing content…".
    await seedEntry(page.request, headers, COMPLEX_UID, {
      required: REPLACE_TARGET,
      shorttext: REPLACE_TARGET,
      component_single: { user: { connect: [{ id: user.id }] } },
    });

    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    await list.open('Complex Content');
    await list.openEntry(REPLACE_TARGET);

    await entry.button('Use existing content…').click();
    const modal = new CopyComponentDialog(page, 'Copy an existing component_single');
    await modal.pickEntry(REPLACE_SOURCE);
    await modal.useContent();
    await new Notifications(page).dismiss(`copied from ${REPLACE_SOURCE}`);

    await entry.saveAndWait();

    /**
     * The copy is saved as a new component: the relation of the replaced one doesn't come along.
     */
    const targetResponse = await page.request.get(
      `/content-manager/collection-types/${COMPLEX_UID}/${entry.documentId()}?locale=en`,
      { headers }
    );
    const { component_single: component } = (await targetResponse.json()).data;
    expect(component).toMatchObject({ shorttext: BLOCK_TEXT });

    const relationResponse = await page.request.get(
      `/content-manager/relations/component-category.component/${component.id}/user?locale=en`,
      { headers }
    );
    expect((await relationResponse.json()).results).toEqual([]);
  });
});
