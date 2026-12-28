import { expect, type Locator, type Page } from '@playwright/test';

import { Navigation } from '../../../components';

/** Settings > Review Workflows (EE): the list of workflows. */
export class WorkflowsPage {
  readonly heading: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Review Workflows', level: 1 });
  }

  /** Through the main navigation and the Settings menu. */
  async open() {
    await new Navigation(this.page).openSettings('Global Settings', 'Review Workflows');
    await expect(this.heading).toBeVisible();
  }

  /** Opens the form of a new workflow (WorkflowPage). */
  async createWorkflow() {
    await this.page.getByRole('link', { name: 'Create new workflow' }).click();
  }

  /** Opens a workflow of the list (WorkflowPage), by its name: the `Edit <name>` link of its row. */
  async openWorkflow(name: string) {
    await this.page.getByRole('link', { name: `Edit ${name}`, exact: true }).click();
  }
}
