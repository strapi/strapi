import { expect, type Locator, type Page } from '@playwright/test';

/** The key of the guided tour's state in localStorage. */
const STORAGE_KEY = 'STRAPI_GUIDED_TOUR';

/**
 * The steps of the guided tour: popovers named after their title, on the page the tour is on
 * (home, Content-Type Builder, Content Manager, API tokens). A step moves on with `Next` (a button,
 * or a link to the next tour's page) or closes with `Got it`.
 */
export class GuidedTour {
  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** A step, by its title: `step('Collection Types')`. */
  step(title: string): Locator {
    return this.page.getByRole('dialog', { name: title, exact: true });
  }

  /**
   * Goes to the next step, with the step's `Next` button. The popovers are fixed to the edge of
   * the viewport, and Playwright can find the button outside of it after scrolling (it depends
   * on the window): `force` skips that check and still clicks the button itself.
   */
  async next(title: string) {
    await this.step(title).getByRole('button', { name: 'Next' }).click({ force: true });
  }

  /** The `Next` link of a step that ends a tour: it opens the page of the next one. */
  nextLink(title: string): Locator {
    return this.step(title).getByRole('link', { name: 'Next' });
  }

  /** Closes a step with its `Got it` button: the user does what it says next. */
  async gotIt(title: string) {
    const step = this.step(title);
    await step.getByRole('button', { name: 'Got it' }).click();
    await expect(step).toBeHidden();
  }

  /**
   * Turns the tour back on for the page's context, from the start: a role's storage state turns
   * it off (`GUIDED_TOUR_OFF`). It writes localStorage once, on a page of the admin's origin that
   * doesn't load the admin (`/admin/init`, its JSON), so the admin can't write over it before
   * the next navigation. The tour then keeps its own progress there.
   */
  async enable() {
    await this.page.goto('/admin/init');
    await this.page.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify({ enabled: true, completedActions: [] }));
    }, STORAGE_KEY);
  }

  /**
   * Whether the tour stored a tour as completed: `contentTypeBuilder`, `contentManager`,
   * `apiTokens`, `strapiCloud`. The page can show a task as done before the admin has written it
   * to localStorage, and a reload in between would show it undone again.
   */
  isCompletedInStorage(tour: string): Promise<boolean> {
    return this.page.evaluate(
      ({ key, name }) => {
        const state = JSON.parse(localStorage.getItem(key) ?? '{}') as {
          tours?: Record<string, { isCompleted?: boolean }>;
        };
        return state.tours?.[name]?.isCompleted === true;
      },
      { key: STORAGE_KEY, name: tour }
    );
  }
}
