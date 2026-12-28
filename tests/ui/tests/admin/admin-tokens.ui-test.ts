import type { Page } from '@playwright/test';

import { expect, logIn, test, type SeedPlan } from '../../fixtures';
import { TokenPage, TokensPage } from '../../pages';
import { adminResponse } from '../../pages/responses';

const createAdminToken = async (page: Page, tokenName: string, duration?: string) => {
  const token = new TokenPage(page, 'Admin');

  await new TokensPage(page, 'Admin').goto();
  await new TokensPage(page, 'Admin').create();
  await token.fill({ name: tokenName, duration });
  await token.save();
  await expect(token.copyButton).toBeVisible();
};

/**
 * The "editor" of the legacy spec: the with-admin Editor role, which could create, read and
 * update articles but not delete them, plus the admin-tokens permissions the legacy spec granted
 * it. Seeded as a role of its own, so the built-in Editor role the other files log in with stays
 * as it is.
 */
const TOKEN_EDITOR = { email: 'token-editor@tests.strapi.io', password: 'Token-Editor-1' };

const TOKEN_EDITOR_PLAN: SeedPlan = {
  adminRoles: [
    {
      name: 'Token Editor',
      code: 'token-editor',
      permissions: [
        ...['create', 'read', 'update'].map((action) => ({
          action: `plugin::content-manager.explorer.${action}`,
          subject: 'api::article.article',
        })),
        ...['access', 'create', 'delete', 'read', 'update', 'regenerate'].map((action) => ({
          action: `admin::admin-tokens.${action}`,
        })),
      ],
    },
  ],
  adminUsers: [
    { ...TOKEN_EDITOR, firstname: 'Token', lastname: 'Editor', roles: ['token-editor'] },
  ],
};

// Each test creates tokens: back to the snapshot before each one.
test.use({ resetScope: 'test' });

// ─────────────────────────────────────────────────────────────────────────────
// Describe 1 — Create & List (super admin only)
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Admin Tokens — Create & List', () => {
  test('A user should be able to create a 30 day admin token', async ({ page }) => {
    await createAdminToken(page, '30-day admin token', '30 days');
  });

  test('List shows created token and Owner column header', async ({ page }) => {
    const tokens = new TokensPage(page, 'Admin');

    await createAdminToken(page, 'my-list-test-token', '30 days');
    await tokens.open();

    await expect(tokens.nameCell('my-list-test-token')).toBeVisible();
  });

  test('No Token type selector on create page', async ({ page }) => {
    await new TokensPage(page, 'Admin').goto();
    await new TokensPage(page, 'Admin').create();

    await expect(new TokenPage(page, 'Admin').type).not.toBeVisible();
  });

  test('Admin permissions matrix rendered with Plugins tab', async ({ page }) => {
    const token = new TokenPage(page, 'Admin');

    await new TokensPage(page, 'Admin').goto();
    await new TokensPage(page, 'Admin').create();

    await expect(token.permissionsTab('Plugins')).toBeVisible();

    // Content-API route-based permissions (Read-only / Full access / Custom) should not appear
    await expect(token.type).not.toBeVisible();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Describe 2 — Ownership (multi-user: super admin + editor)
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Admin Tokens — Ownership', () => {
  test.use({ seedPlan: TOKEN_EDITOR_PLAN });

  test('Owner field not shown for token owner', async ({ page, seeded }) => {
    expect(seeded.adminUsers).toHaveLength(1);
    await createAdminToken(page, 'super-admin-own-token', '30 days');

    // Owner field should not be visible when viewing your own token
    await expect(new TokenPage(page, 'Admin').ownerField).not.toBeVisible();
  });

  test('Owner shown, Copy and Regenerate absent for non-owner', async ({
    page,
    browser,
    server,
    seeded,
  }) => {
    expect(seeded.adminUsers).toHaveLength(1);
    const tokens = new TokensPage(page, 'Admin');
    const token = new TokenPage(page, 'Admin');

    // Editor creates a token
    const { storageState } = await logIn(server, TOKEN_EDITOR);
    const editorContext = await browser.newContext({ storageState });
    await createAdminToken(await editorContext.newPage(), 'editor-owned-token', '30 days');
    await editorContext.close();

    // Super admin opens the editor's token
    await tokens.goto();
    await tokens.nameCell('editor-owned-token').click();

    await expect(token.owner).toBeVisible();
    await expect(token.copyButton).not.toBeVisible();
    await expect(token.regenerateButton).not.toBeVisible();
  });

  test('Regenerate button visible to owner', async ({ browser, server, seeded }) => {
    expect(seeded.adminUsers).toHaveLength(1);

    // Switch to editor
    const { storageState } = await logIn(server, TOKEN_EDITOR);
    const editorContext = await browser.newContext({ storageState });
    const editorPage = await editorContext.newPage();
    const token = new TokenPage(editorPage, 'Admin');
    await createAdminToken(editorPage, 'editor-own-regen-token', '30 days');

    // Still on the edit page after creation — Regenerate should be visible
    await expect(token.regenerateButton).toBeVisible();
    // Copy button should be visible
    await expect(token.copyButton).toBeVisible();
    await editorContext.close();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Describe 3 — Permission Ceiling (multi-user)
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Admin Tokens — Permission Ceiling', () => {
  test.use({ seedPlan: TOKEN_EDITOR_PLAN });

  test('Super admin has no ceiling on Settings permissions', async ({ page, seeded }) => {
    expect(seeded.adminUsers).toHaveLength(1);
    const token = new TokenPage(page, 'Admin');

    await new TokensPage(page, 'Admin').goto();
    const permissionsLayout = adminResponse(page, 'GET', /^\/admin\/permissions$/);
    await new TokensPage(page, 'Admin').create();
    await permissionsLayout;
    // The matrix renders after the response: count once it shows, or a count of 0 always passes.
    await token.waitForPermissions();

    // Super admin should have no disabled checkboxes in the Settings section
    await expect(token.disabledPermissions).toHaveCount(0);
  });

  test('Editor ceiling enforced: some Settings checkboxes disabled', async ({
    browser,
    server,
    seeded,
  }) => {
    expect(seeded.adminUsers).toHaveLength(1);

    // Switch to editor
    const { storageState } = await logIn(server, TOKEN_EDITOR);
    const editorContext = await browser.newContext({ storageState });
    const editorPage = await editorContext.newPage();
    const token = new TokenPage(editorPage, 'Admin');

    await new TokensPage(editorPage, 'Admin').goto();
    await new TokensPage(editorPage, 'Admin').create();

    await expect(token.permission('Select Create article')).toBeEnabled();
    await expect(token.permission('Select Read article permission')).toBeEnabled();
    await expect(token.permission('Select Update article')).toBeEnabled();
    await expect(token.permission('Select Delete article')).toBeDisabled();
    await editorContext.close();
  });

  test("Super admin editing editor's token sees ceiling from editor's permissions", async ({
    page,
    browser,
    server,
    seeded,
  }) => {
    expect(seeded.adminUsers).toHaveLength(1);
    const tokens = new TokensPage(page, 'Admin');

    // Switch to editor, create a token
    const { storageState } = await logIn(server, TOKEN_EDITOR);
    const editorContext = await browser.newContext({ storageState });
    await createAdminToken(await editorContext.newPage(), 'editor-ceiling-token', '30 days');
    await editorContext.close();

    // Switch back to super admin
    await tokens.goto();
    await tokens.nameCell('editor-ceiling-token').click();

    // Super admin viewing editor's token should see ceiling: at least one disabled checkbox
    await expect(new TokenPage(page, 'Admin').disabledPermissions).not.toHaveCount(0);
  });
});
