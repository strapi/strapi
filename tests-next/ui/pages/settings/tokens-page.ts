import { expect, type Locator, type Page } from '@playwright/test';

import { Navigation } from '../../components';

/** The three kinds of tokens of the Settings, which share their list and form layouts. */
export type TokenKind = 'API' | 'Transfer' | 'Admin';

const TOKENS: Record<TokenKind, { path: string; section: string }> = {
  API: { path: 'api-tokens', section: 'Global Settings' },
  Transfer: { path: 'transfer-tokens', section: 'Global Settings' },
  Admin: { path: 'admin-tokens', section: 'Administration panel' },
};

/**
 * Settings > API Tokens, Transfer Tokens or Admin Tokens: the list of tokens of one kind,
 * `new TokensPage(page, 'Transfer')`.
 */
export class TokensPage {
  readonly heading: Locator;

  private readonly page: Page;

  private readonly kind: TokenKind;

  constructor(page: Page, kind: TokenKind) {
    this.page = page;
    this.kind = kind;
    this.heading = page.getByRole('heading', { name: `${kind} Tokens`, level: 1 });
  }

  async goto() {
    await this.page.goto(`/admin/settings/${TOKENS[this.kind].path}`);
    await expect(this.heading).toBeVisible();
  }

  /** Through the main navigation and the Settings menu. */
  async open() {
    await new Navigation(this.page).openSettings(TOKENS[this.kind].section, `${this.kind} Tokens`);
    await expect(this.heading).toBeVisible();
  }

  /**
   * Opens the create form (TokenPage). The control is a link for API and Admin tokens and a
   * button for Transfer tokens; an empty Admin Tokens list shows the link twice (header and
   * empty state).
   */
  async create() {
    const name = `Create new ${this.kind} Token`;
    await this.page
      .getByRole('link', { name, exact: true })
      .or(this.page.getByRole('button', { name, exact: true }))
      .first()
      .click();
    await expect(new TokenPage(this.page, this.kind).createHeading).toBeVisible();
  }

  /** The row of a token, by its exact name. */
  row(name: string) {
    return this.page
      .getByRole('row')
      .filter({ has: this.page.getByRole('gridcell', { name, exact: true }) });
  }

  /** The `Edit <name>` link of a token's row, which opens its edit form. */
  editLink(name: string) {
    return this.page.getByRole('link', { name: `Edit ${name}`, exact: true });
  }

  /** The cell of a token's name, which opens its edit form when clicked. */
  nameCell(name: string) {
    return this.page.getByRole('gridcell', { name, exact: true });
  }
}

/** A token's create or edit form, of one kind. */
export class TokenPage {
  readonly createHeading: Locator;

  readonly name: Locator;

  readonly duration: Locator;

  readonly type: Locator;

  readonly copyButton: Locator;

  readonly regenerateButton: Locator;

  /** The disabled permission checkboxes of an Admin token: those above the owner's own. */
  readonly disabledPermissions: Locator;

  private readonly page: Page;

  constructor(page: Page, kind: TokenKind) {
    this.page = page;
    this.createHeading = page.getByRole('heading', { name: `Create ${kind} Token`, level: 1 });
    this.name = page.getByRole('textbox', { name: 'Name' });
    this.duration = page.getByRole('combobox', { name: 'Token duration' });
    this.type = page.getByRole('combobox', { name: 'Token type' });
    this.copyButton = page.getByRole('button', { name: 'Copy', exact: true });
    this.regenerateButton = page.getByRole('button', { name: 'Regenerate', exact: true });
    this.disabledPermissions = page.getByRole('checkbox', { disabled: true });
  }

  /** Fills the form: duration and type are options of their selects (`30 days`, `Full access`). */
  async fill({ name, duration, type }: { name: string; duration?: string; type?: string }) {
    await this.name.fill(name);
    if (duration !== undefined) {
      await this.duration.click();
      await this.page.getByRole('option', { name: duration }).click();
    }
    if (type !== undefined) {
      await this.type.click();
      await this.page.getByRole('option', { name: type }).click();
    }
  }

  async save() {
    await this.page.getByRole('button', { name: 'Save', exact: true }).click();
  }

  /** Regenerates the token, from the header's `Regenerate` and the confirmation's. */
  async regenerate() {
    await this.regenerateButton.click();
    const dialog = this.page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'Regenerate', exact: true }).click();
    await expect(dialog).toBeHidden();
  }

  /** The notice of a new Transfer token: `Make sure to copy this token…`. */
  get copyNotice() {
    return this.page.getByText(/copy this token/);
  }

  /** The expiration date of a new Transfer token. */
  get expiration() {
    return this.page.getByText('Expiration date:');
  }

  /** The Owner of an Admin token, shown to a user who doesn't own it. */
  get owner() {
    return this.page.getByText('Owner');
  }

  /** The Owner field, as a labelled field. */
  get ownerField() {
    return this.page.getByLabel('Owner');
  }

  /** Waits for an Admin token's permissions matrix: its "Select all Create permissions" box. */
  async waitForPermissions() {
    await expect(
      this.page.getByRole('checkbox', { name: 'Select all Create permissions' })
    ).toBeVisible();
  }

  /** A tab of an Admin token's permissions: `Plugins`, `Settings`. */
  permissionsTab(name: string) {
    return this.page.getByRole('tab', { name, exact: true });
  }

  /** A permission checkbox by its label: `Select Create article permission`. */
  permission(label: string) {
    return this.page.getByRole('checkbox', { name: label });
  }
}
