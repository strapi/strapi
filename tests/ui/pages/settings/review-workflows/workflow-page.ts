import type { Locator, Page } from '@playwright/test';

/** Settings > Review Workflows > a workflow (EE): its name, content types and stages. */
export class WorkflowPage {
  readonly name: Locator;

  /** The stage an entry must reach before it can be published. Its text is the stage's name. */
  readonly requiredStage: Locator;

  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.name = page.getByRole('textbox', { name: 'Workflow name' });
    this.requiredStage = page.getByRole('combobox', { name: 'Required stage for publishing' });
  }

  /** The title of the page: the workflow's name once saved. */
  heading(name: string): Locator {
    return this.page.getByRole('heading', { name, level: 1, exact: true });
  }

  /**
   * Assigns the workflow to a content type, by display name, in the `Applies to` multi-select,
   * and closes the select.
   */
  async associateTo(displayName: string) {
    await this.page.getByRole('combobox', { name: 'Applies to' }).click();
    await this.page.getByRole('option', { name: displayName }).click();
    await this.page.keyboard.press('Escape');
  }

  /** A stage of the workflow, by name: the region of its accordion. */
  stage(name: string): Locator {
    return this.page.getByRole('region', { name, exact: true });
  }

  /**
   * Adds a stage at the end of the workflow, with its name and color (`Blue`, `Lilac`…). A new
   * stage is the one region without a name until its name is typed.
   */
  async addStage(name: string, color: string) {
    await this.page.getByRole('button', { name: 'Add stage' }).click();
    await this.stage('').getByLabel('Stage name*').fill(name);
    // The color is a group of swatches, one radio per color, named after it
    await this.stage(name).getByRole('radio', { name: color, exact: true }).check();
  }

  /** Picks the stage an entry must reach before it can be published. */
  async setRequiredStage(name: string) {
    await this.requiredStage.click();
    await this.page.getByRole('option', { name, exact: true }).click();
  }

  /** Saves the workflow. The test waits for the `Created workflow`/`Updated workflow` notification. */
  async save() {
    await this.page.getByRole('button', { name: 'Save', exact: true }).click();
  }
}
