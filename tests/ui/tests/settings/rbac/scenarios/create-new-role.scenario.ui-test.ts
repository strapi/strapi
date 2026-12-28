import type { Page } from '@playwright/test';

import { expect, test } from '../../../../fixtures';
import { RolePage, RolesPage, UserPage, UsersPage } from '../../../../pages';

// Constants for the scenario
const OLD_ROLE = { name: 'Editor' };
const NEW_ROLE = { name: 'Publisher', description: 'Role with publishing capabilities' };
const TARGET_USER = {
  firstname: 'Editor',
  lastname: 'Testing',
  email: 'editor@testing.com',
  password: 'Testing123!',
};
/** The actions step 3 adds to the role, on top of Publish that it removes. */
const EDITED_ACTIONS = ['Read', 'Update', 'Create', 'Delete'];
const USER_FULL_NAME = `${TARGET_USER.firstname} ${TARGET_USER.lastname}`;

// A user of its own with the Editor role, not the `editor` role user the other files log in with.
test.use({ seedPlan: { adminUsers: [{ ...TARGET_USER, roles: ['strapi-editor'] }] } });

/** The pages of the scenario, opened on the admin home. */
const openAdmin = async (page: Page) => {
  await page.goto('/admin');
  return {
    roles: new RolesPage(page),
    role: new RolePage(page),
    users: new UsersPage(page),
    user: new UserPage(page),
  };
};

/** Replaces the user's role, from the Users page. */
const assignRoleToUser = async (
  { users, user }: Awaited<ReturnType<typeof openAdmin>>,
  from: string,
  to: string
) => {
  await users.open();
  await users.openUser(USER_FULL_NAME);
  await user.changeRoles({ remove: [from], add: [to] });
  await user.save();
};

// One flow, one step per test: each step builds on the data the previous one wrote (the `file`
// reset scope keeps it), and gets its own test timeout. The flow is too long for one on WebKit
// in CI. Serial: a failed step skips the next ones, and a step never runs alone.
test.describe('RBAC - Full Role Management Flow', () => {
  test.describe.configure({ mode: 'serial' });

  test('Administrator creates a role with the publish permission', async ({ page }) => {
    const { roles, role } = await openAdmin(page);

    await roles.open();
    await roles.addRole();
    await role.fill(NEW_ROLE);
    await role.openPermissionsTab('Collection Types');
    await role.permission('Publish', 'article').check();
    await role.create();

    // Verify the new role in the list
    await roles.open();

    await expect(roles.row(NEW_ROLE.name)).toBeVisible();
    await expect(roles.cell(NEW_ROLE.name, NEW_ROLE.name)).toBeVisible();
    await expect(roles.cell(NEW_ROLE.name, NEW_ROLE.description)).toBeVisible();
  });

  test('Administrator assigns the role to a user', async ({ page, seeded }) => {
    const [{ email }] = seeded.adminUsers;
    const pages = await openAdmin(page);

    await assignRoleToUser(pages, OLD_ROLE.name, NEW_ROLE.name);

    // Verify the user has the correct role
    await pages.users.open();

    await expect(pages.users.row(`${USER_FULL_NAME} ${email} ${NEW_ROLE.name}`)).toBeVisible();
  });

  test('Administrator edits the permissions of the role', async ({ page }) => {
    const { roles, role } = await openAdmin(page);

    await roles.open();
    await roles.openRole(NEW_ROLE.name);
    await role.openPermissionsTab('Collection Types');
    for (const action of EDITED_ACTIONS) {
      await role.permission(action, 'article').check();
    }
    await role.permission('Publish', 'article').uncheck();
    await role.save();

    // Verify the edited permissions are saved: reopen the role from the list
    await roles.open();

    await expect(roles.row(NEW_ROLE.name)).toBeVisible();

    await roles.openRole(NEW_ROLE.name);
    await role.openPermissionsTab('Collection Types');

    for (const action of EDITED_ACTIONS) {
      await expect(role.permission(action, 'article')).toBeChecked();
    }
    await expect(role.permission('Publish', 'article')).not.toBeChecked();
  });

  test('Administrator gives the user back its role and deletes the new one', async ({ page }) => {
    const pages = await openAdmin(page);

    await assignRoleToUser(pages, NEW_ROLE.name, OLD_ROLE.name);

    await pages.roles.open();
    await pages.roles.deleteRole(NEW_ROLE.name);

    // Verify the role has been deleted
    await expect(pages.roles.row(NEW_ROLE.name)).toBeHidden();
  });
});
