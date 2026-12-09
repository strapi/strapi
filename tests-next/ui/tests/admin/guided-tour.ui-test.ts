import { CREDENTIALS, expect, test } from '../../fixtures';
import { GuidedTour } from '../../components';
import {
  ContentTypeBuilderPage,
  EditViewPage,
  HomePage,
  ListViewPage,
  TokenPage,
  TokensPage,
} from '../../pages';

/** The Content Manager of the collection type the test creates (`guided tour`). */
const GUIDED_TOUR_COLLECTION_CONTENT_MANAGER_URL =
  /\/admin\/content-manager\/collection-types\/api::guided-tour\.guided-tour/;

/**
 * CE only, as in the legacy spec (`edition !== 'EE'`): the tests have no `@ee` or `@smoke` tag,
 * so only CE runs pick them up (EE runs replay `@ee` and `@smoke` only).
 */
test.describe('Guided tour', () => {
  // Explicit size + scale so local headed runs match CI; tour popovers sit near the bottom edge.
  test.use({ deviceScaleFactor: 1, viewport: { width: 1920, height: 1200 } });

  test.beforeEach(async ({ page }) => {
    await new GuidedTour(page).enable();
    await new HomePage(page).goto(CREDENTIALS.admin.firstname);
  });

  test('should be greeted with the Guided Tour Overview', async ({ page }) => {
    const { guidedTour } = new HomePage(page);

    await expect(guidedTour.heading).toBeVisible();
    await expect(guidedTour.task('Create your schema')).toBeVisible();
    await expect(guidedTour.task('Create and publish content')).toBeVisible();
    await expect(guidedTour.task('Copy an API token')).toBeVisible();
    await expect(guidedTour.task('Deploy your application to Strapi Cloud')).toBeVisible();
  });

  test.describe(() => {
    // The test saves a content type in the Content-Type Builder: the app is restored after it.
    test.use({ changesSchema: true });
    // The API tokens tour waits for `Copy` to write the token to the clipboard, as the legacy
    // projects allowed (WebKit: read only).
    test.use({
      permissions: async ({ browserName }, use) =>
        use(
          browserName === 'chromium' ? ['clipboard-read', 'clipboard-write'] : ['clipboard-read']
        ),
    });

    test('should start and complete each tour', async ({ page }) => {
      const home = new HomePage(page);
      const tour = new GuidedTour(page);
      const builder = new ContentTypeBuilderPage(page);
      const list = new ListViewPage(page);
      const entry = new EditViewPage(page);
      const { guidedTour } = home;

      /**
       * Content Type Builder
       */
      await expect(guidedTour.start('Create your schema')).toBeEnabled();
      await guidedTour.start('Create your schema').click();
      await expect(page).toHaveURL(/\/plugins\/content-type-builder/);
      await expect(tour.step('Welcome to the Content-Type Builder!')).toBeVisible();

      await tour.next('Welcome to the Content-Type Builder!');
      await tour.next('Collection Types');
      await tour.next('Single Types');
      await tour.next('Components');
      await tour.next('Your turn — Build something!');

      await builder.startContentType('collection');
      await builder.typeDialog.displayName.fill('guided tour');
      await builder.typeDialog.continue();

      // The empty list and the tour's anchor mount before the step's popover.
      await expect(builder.addNewFieldButton).toBeVisible();
      await expect(tour.step('Add a field to bring it to life')).toBeVisible();
      await tour.gotIt('Add a field to bring it to life');

      // Add field to collection type
      await builder.addNewField();
      await builder.fieldDialog.pickType('Text');
      await builder.fieldDialog.name.fill('testField');
      // Not `finish()`, which waits for no dialog at all: the tour's next step is one.
      await builder.fieldDialog.button('Finish').click();

      await expect(tour.step("Don't leave without saving!")).toBeVisible();
      await tour.gotIt("Don't leave without saving!");
      await builder.save();

      await expect(tour.step('First Step: Done! 🎉')).toBeVisible();
      await tour.nextLink('First Step: Done! 🎉').click();

      await expect(page).toHaveURL(GUIDED_TOUR_COLLECTION_CONTENT_MANAGER_URL);
      await home.goto(CREDENTIALS.admin.firstname);

      await expect(guidedTour.done('Create your schema')).toBeVisible();
      await expect(guidedTour.progress('25%')).toBeVisible();

      /**
       * Content Manager
       */
      await guidedTour.start('Create and publish content').click();
      await expect(tour.step('Content manager')).toBeVisible();
      await tour.next('Content manager');
      await expect(tour.step('Create new entry')).toBeVisible();
      await tour.next('Create new entry');
      await list.createEntry();
      await expect(tour.step('Fields')).toBeVisible();
      await tour.next('Fields');
      await expect(tour.step('Publish')).toBeVisible();
      await tour.gotIt('Publish');
      await entry.textField('title').fill('Test');
      await entry.publishButton.click();
      await expect(tour.step('Time to setup API tokens!')).toBeVisible();
      await tour.nextLink('Time to setup API tokens!').click();

      await expect(page).toHaveURL(/\/admin\/settings\/api-tokens/);
      await home.goto(CREDENTIALS.admin.firstname);

      await expect(guidedTour.done('Create and publish content')).toBeVisible();
      await expect(guidedTour.progress('50%')).toBeVisible();

      /**
       * API Tokens
       */
      await guidedTour.start('Copy an API token').click();
      await expect(tour.step('Last but not least, API tokens')).toBeVisible();
      await tour.next('Last but not least, API tokens');
      await expect(tour.step('Manage an API token')).toBeVisible();
      await tour.next('Manage an API token');
      await new TokensPage(page, 'API').editLink('Read Only').click();

      await expect(tour.step('View API token')).toBeVisible();
      await tour.gotIt('View API token');

      /**
       * TODO:
       * Currently the test environment does not work with ENCRYPTION_KEY,
       * so we have to regenerate the token instead of clicking view token directly.
       * In a real app generated with create-strapi-app the view token button is enabled by
       * default.
       *
       * Replace the regeneration below with a click on `View token`.
       */
      const token = new TokenPage(page, 'API');
      await token.regenerate();

      await expect(tour.step('Copy your API token')).toBeVisible();
      await tour.gotIt('Copy your API token');
      await token.copyButton.click();
      const deployStep = "Congratulations, it's time to deploy your application!";
      await expect(tour.step(deployStep)).toBeVisible();
      await tour.nextLink(deployStep).click();

      await expect(guidedTour.heading).toBeVisible();
      await expect(guidedTour.done('Copy an API token')).toBeVisible();
      await expect(guidedTour.progress('75%')).toBeVisible();

      /**
       * Deploy
       */
      await guidedTour
        .link('Deploy your application to Strapi Cloud', 'Read documentation')
        .click();

      // No reload here: the page can show the task as done before the admin has stored it, and a
      // reload would show it undone again.
      await expect.poll(() => tour.isCompletedInStorage('strapiCloud')).toBe(true);

      await expect(guidedTour.done('Deploy your application to Strapi Cloud')).toBeVisible();
      await expect(guidedTour.progress('100%')).toBeVisible();
    });
  });
});
