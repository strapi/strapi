import { expect, type Locator, type Page } from '@playwright/test';

import { adminResponse } from '../responses';

/** Settings > Roles > a role: the create form (`/new`) and the edit form (`/:id`). */
export class RolePage {
  readonly name: Locator;

  readonly description: Locator;

  /** The title of the edit form (`/:id`). */
  readonly editHeading: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.name = page.getByRole('textbox', { name: 'Name' });
    this.description = page.getByRole('textbox', { name: 'Description' });
    this.editHeading = page.getByRole('heading', { name: 'Edit a role', level: 1 });
  }

  async goto(id: number | 'new') {
    await this.page.goto(`/admin/settings/roles/${id}`);
    await expect(this.name).toBeVisible();
  }

  async fill({ name, description }: { name?: string; description?: string }) {
    if (name !== undefined) await this.name.fill(name);
    if (description !== undefined) await this.description.fill(description);
  }

  /** A tab of the permissions: `Collection Types`, `Single Types`, `Plugins`, `Settings`. */
  async openPermissionsTab(tab: string) {
    await this.page.getByRole('tab', { name: tab }).click();
  }

  /**
   * The checkbox of one action on one content type, by their display names:
   * `permission('Publish', 'article')`.
   */
  permission(action: string, subject: string) {
    return this.page.getByRole('checkbox', {
      name: `Select ${action} ${subject} permission`,
      exact: true,
    });
  }

  /** Expands a content type of the permissions, by display name, to show its fields and locales. */
  async openSubject(displayName: string) {
    await this.page.getByRole('button', { name: displayName, exact: true }).click();
  }

  /**
   * The checkbox of every action on one locale (i18n), in an expanded content type:
   * `allLocalePermissions('French (fr)')`.
   */
  allLocalePermissions(locale: string) {
    return this.page.getByRole('checkbox', { name: `Select all ${locale} permissions` });
  }

  /**
   * The checkbox of one action on one locale (i18n), by locale code: `localePermission('fr',
   * 'Create')`.
   */
  localePermission(code: string, action: string) {
    return this.page.getByRole('checkbox', {
      name: `Select ${code} ${action} permission`,
      exact: true,
    });
  }

  /** Creates the role: the form then opens the new role's edit page. */
  async create() {
    await this.page.getByRole('button', { name: 'Save' }).click();
    await expect(this.page).toHaveURL(/\/admin\/settings\/roles\/\d+$/);
  }

  /** Saves an existing role: its permissions, then its name and description. */
  async save() {
    const saved = adminResponse(this.page, 'PUT', /^\/admin\/roles\/\d+$/);
    await this.page.getByRole('button', { name: 'Save' }).click();
    await saved;
  }
}
