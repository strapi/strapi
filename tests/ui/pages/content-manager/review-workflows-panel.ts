import { expect, type Locator, type Page } from '@playwright/test';

import { Notifications } from '../../components';
import { adminResponse } from '../responses';

/**
 * The Review Workflows panel of the Content Manager edit view (EE): the entry's assignee and
 * review stage. It shows on the entries of a content type a workflow is assigned to. The preview
 * header shows the same assignee and stage controls, so this works on the preview page too.
 */
export class ReviewWorkflowsPanel {
  /** The title of the panel. */
  readonly heading: Locator;

  /** The assignee of the entry: its value is the user's full name. */
  readonly assignee: Locator;

  /** The review stage of the entry: its text is the stage's name. */
  readonly stage: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Review Workflows' });
    this.assignee = page.getByRole('combobox', { name: 'Assignee' });
    this.stage = page.getByRole('combobox', { name: 'Review stage' });
  }

  /** An option of the open assignee or stage combobox, by its name. */
  option(name: string): Locator {
    return this.page.getByRole('option', { name, exact: true });
  }

  /**
   * Assigns the entry to an admin user, by full name (`Editor Tests`), and waits for the update
   * and its `Assignee updated.` notification, which it closes.
   */
  async assignTo(fullName: string) {
    await expect(this.assignee).toBeVisible();
    await this.assignee.click();
    const updated = adminResponse(this.page, 'PUT', /\/assignee$/);
    await this.option(fullName).click();
    await updated;
    await new Notifications(this.page).dismiss('Assignee updated.');
  }

  /**
   * Moves the entry to a review stage, and waits for the update and its `Review stage updated.`
   * notification, which it closes.
   */
  async moveTo(stage: string) {
    await expect(this.stage).toBeVisible();
    await this.stage.click();
    const updated = adminResponse(this.page, 'PUT', /\/stage$/);
    await this.option(stage).click();
    await updated;
    await new Notifications(this.page).dismiss('Review stage updated.');
  }
}
