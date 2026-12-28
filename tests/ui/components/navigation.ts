import { expect, type Page } from '@playwright/test';

/**
 * The main navigation of the admin panel, the Content Manager menu and the Settings menu. Page
 * Objects open their page through it, so a change to the menus is fixed here only.
 */
export class Navigation {
  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** A link of the main navigation, by its name: `Content Manager`, `Settings`… */
  mainLink(name: string) {
    // Exact: "Profile settings" on the home page also contains "Settings".
    return this.page.getByRole('navigation').getByRole('link', { name, exact: true });
  }

  /**
   * A link of the Settings menu, in its section: `settingsLink('Administration panel', 'Roles')`.
   * Two sections have a `Roles` link (admin and Users & Permissions).
   */
  settingsLink(section: string, name: string) {
    return this.page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('listitem')
      .filter({ has: this.page.getByText(section, { exact: true }) })
      .getByRole('link', { name, exact: true });
  }

  /** A link of the Content Manager menu, by display name: `contentManagerLink('Products')`. */
  contentManagerLink(name: string) {
    return this.page
      .getByRole('navigation', { name: 'Content Manager' })
      .getByRole('link', { name, exact: true });
  }

  /** A folder of the Content Manager menu (Content-Type Builder folders): its toggle button. */
  contentManagerFolder(name: string) {
    return this.page
      .getByRole('navigation', { name: 'Content Manager' })
      .getByRole('button', { name, exact: true });
  }

  /** A link of the Content Manager menu inside a folder: the folder's list item holds both. */
  contentManagerFolderLink(folder: string, name: string) {
    return this.page
      .getByRole('navigation', { name: 'Content Manager' })
      .getByRole('listitem')
      .filter({ has: this.page.getByRole('button', { name: folder, exact: true }) })
      .getByRole('link', { name, exact: true });
  }

  /**
   * The button of the logged-in user, at the bottom of the main navigation, by the user's full
   * name (`Admin Tests`). Its accessible name starts with the user's initials.
   */
  userButton(fullName: string) {
    return this.page.getByRole('navigation').getByRole('button', { name: fullName });
  }

  /** Opens the user menu and picks one of its items: `Profile settings`, `Log out`. */
  async openUserMenuItem(fullName: string, item: string) {
    await this.userButton(fullName).click();
    await this.page.getByRole('menuitem', { name: item, exact: true }).click();
  }

  /** Opens a content type in the Content Manager from the menus, the way a user does. */
  async openContentManager(displayName: string) {
    await this.mainLink('Content Manager').click();
    const link = this.contentManagerLink(displayName);
    await expect(link).toBeVisible();
    await link.click();
  }

  /** Opens a Settings page from the menus, the way a user does. */
  async openSettings(section: string, name: string) {
    await this.mainLink('Settings').click();
    const link = this.settingsLink(section, name);
    await expect(link).toBeVisible();
    await link.click();
  }
}
