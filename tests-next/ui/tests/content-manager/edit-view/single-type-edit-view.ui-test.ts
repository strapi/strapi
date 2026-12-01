import { BASE_SEED, expect, test } from '../../../fixtures';
import { EditViewPage } from '../../../pages';
import { BlocksField } from '../../../pages/content-manager/blocks-field';
import { DynamicZone } from '../../../pages/content-manager/dynamic-zone';
import { ConfirmDialog, Navigation, Notifications } from '../../../components';

test.describe('Edit View', () => {
  // The shop, products and homepage of the base seed, back before each test: each one writes.
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'shop')).toBe(true);
    await page.goto('/admin');
  });

  test.describe('Single Type', () => {
    const EDIT_URL = /\/admin\/content-manager\/single-types\/api::homepage.homepage(\?.*)?/;
    const SHOP_URL = /\/admin\/content-manager\/single-types\/api::shop.shop(\?.*)?/;

    test('as a user I want to be warned if I try to publish content that has draft relations on components within a dynamic zone', async ({
      page,
    }) => {
      const entry = new EditViewPage(page);

      await new Navigation(page).openContentManager('Shop');
      await expect(page).toHaveURL(SHOP_URL);

      await new DynamicZone(page).toggle('Product carousel - 23/24 kits');
      await entry.addRelation('products', 'Nike Mens 23/24 Away Stadium Jersey');
      await expect(entry.saveButton).toBeEnabled();

      const confirmationDialog = entry.confirmationDialog;

      await entry.publishButton.click();
      await expect(confirmationDialog).toBeVisible();
      await expect(
        confirmationDialog.getByText(/This entry is related to 1 draft entry/)
      ).toBeVisible();
      await expect(
        confirmationDialog.getByText(/not be included in the published version/)
      ).toBeVisible();
      await expect(
        confirmationDialog.getByRole('button', { name: 'Publish without relations' })
      ).toBeVisible();
      await new ConfirmDialog(page).cancel();
      await expect(confirmationDialog).not.toBeVisible();

      await entry.publishButton.click();
      await expect(confirmationDialog).toBeVisible();
      await expect(
        confirmationDialog.getByText(/This entry is related to 1 draft entry/)
      ).toBeVisible();
      await expect(
        confirmationDialog.getByText(/not be included in the published version/)
      ).toBeVisible();
    });

    test('as a user I want to create and publish a document at the same time, then modify and save that document.', async ({
      page,
    }) => {
      const entry = new EditViewPage(page);

      await new Navigation(page).openContentManager('Homepage');

      /**
       * Now we're in the edit view.
       */
      await expect(page).toHaveURL(EDIT_URL);

      await expect(entry.heading('Homepage')).toBeVisible();
      await expect(entry.headerActionsButton).not.toBeDisabled();

      /**
       * There should be two tabs, draft and published.
       * The draft tab should be active by default.
       * The published tab should be disabled.
       */
      await expect(entry.tab('Draft')).toBeVisible();
      await expect(entry.tab('Published')).toBeVisible();
      await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
      await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
      await expect(entry.tab('Draft')).not.toBeDisabled();
      await expect(entry.tab('Published')).toBeDisabled();

      /**
       * Both the publish & save button should be enabled only after we start filling in the form
       * and it should disable itself after we save the entry. The publish button should still be enabled.
       */
      await expect(entry.saveButton).toBeDisabled();
      await expect(entry.publishButton).toBeDisabled();
      await entry.textField('title').fill('Welcome to AFC Richmond');

      await entry.publishAndWait();

      /**
       * When we click publish, we should stay on the draft tab but check the published tab to ensure
       * all the actions are disabled, going back to the draft tab will tell us what actions are then
       * available.
       */
      await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
      await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
      await expect(entry.tab('Published')).toBeEnabled();
      await entry.tab('Published').click();
      await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'false');
      await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'true');
      await expect(entry.saveButton).toBeDisabled();
      await expect(entry.publishButton).toBeDisabled();

      await entry.tab('Draft').click();
      await expect(entry.saveButton).toBeDisabled();
      await expect(entry.publishButton).toBeDisabled();
      await expect(entry.documentActionsButton).not.toBeDisabled();

      await entry.documentActionsButton.click();
      await expect(entry.documentAction('Unpublish')).not.toBeDisabled();
      await expect(entry.documentAction('Discard changes')).toBeDisabled();
      await page.keyboard.press('Escape'); // close the menu since we're not actioning on it atm.

      const contentBlock = new BlocksField(page, 'content').editor;
      await contentBlock.click();
      await contentBlock.fill(
        "We're a premier league football club based in South West London with a vicious rivalry with Fulham. Because who doens't hate them?"
      );

      await entry.saveAndWait();

      await expect(entry.documentStatus('modified')).toBeVisible();
    });

    test('as a user I want to create a document, then modify that document', async ({ page }) => {
      const entry = new EditViewPage(page);

      await new Navigation(page).openContentManager('Homepage');

      /**
       * Now we're in the edit view.
       */
      await expect(page).toHaveURL(EDIT_URL);

      await expect(entry.heading('Homepage')).toBeVisible();
      await expect(entry.headerActionsButton).not.toBeDisabled();

      /**
       * There should be two tabs, draft and published.
       * The draft tab should be active by default.
       * The published tab should be disabled.
       */
      await expect(entry.tab('Draft')).toBeVisible();
      await expect(entry.tab('Published')).toBeVisible();
      await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
      await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
      await expect(entry.tab('Draft')).not.toBeDisabled();
      await expect(entry.tab('Published')).toBeDisabled();

      /**
       * Both the publish & save button should be enabled only after we start filling in the form
       * and it should disable itself after we save the entry. The publish button should still be enabled.
       */
      await expect(entry.saveButton).toBeDisabled();
      await expect(entry.publishButton).toBeDisabled();
      await entry.textField('title').fill('Welcome to AFC Richmond');

      await entry.saveAndWait();

      await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
      await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
      await expect(entry.tab('Draft')).toBeEnabled();
      await expect(entry.tab('Published')).toBeDisabled();

      // the title should update post save because it's the `mainField` of the content-type
      await expect(entry.heading('Welcome to AFC Richmond')).toBeVisible();
      await expect(entry.heading('Homepage')).not.toBeVisible();
      await expect(entry.saveButton).toBeDisabled();
      await expect(entry.publishButton).not.toBeDisabled();

      const contentBlock = new BlocksField(page, 'content').editor;
      await contentBlock.click();
      await contentBlock.fill(
        "We're a premier league football club based in South West London with a vicious rivalry with Fulham. Because who doens't hate them?"
      );

      await expect(entry.saveButton).not.toBeDisabled();

      await entry.saveAndWait();

      await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
      await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
      await expect(entry.tab('Draft')).toBeEnabled();
      await expect(entry.tab('Published')).toBeDisabled();
      await expect(entry.documentStatus('modified')).not.toBeVisible();
    });

    test('as a user I want to be able to discard my changes', async ({ page }) => {
      const entry = new EditViewPage(page);

      await new Navigation(page).openContentManager('Shop');
      await entry.waitFor('UK Shop');

      await entry.publishAndWait();

      await entry.documentActionsButton.click();
      await expect(entry.documentAction('Discard changes')).toBeDisabled();
      await page.keyboard.press('Escape'); // close the menu since we're not actioning on it atm.

      await entry.textFieldAt('title').fill('International Shop');
      await entry.saveAndWait();

      await entry.documentActionsButton.click();
      await expect(entry.documentAction('Discard changes')).not.toBeDisabled();
      await entry.documentAction('Discard changes').click();
      await new ConfirmDialog(page).confirm();

      await new Notifications(page).dismiss('Changes discarded');

      await expect(entry.heading('UK Shop')).toBeVisible();
    });

    test('as a user I want to unpublish a document', async ({ page }) => {
      const entry = new EditViewPage(page);

      await new Navigation(page).openContentManager('Shop');
      await entry.waitFor('UK Shop');

      await expect(entry.tab('Draft')).toBeVisible();
      await expect(entry.tab('Published')).toBeVisible();
      await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
      await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
      await expect(entry.tab('Draft')).not.toBeDisabled();
      await expect(entry.tab('Published')).toBeDisabled();

      await entry.publishAndWait();

      await expect(entry.tab('Draft')).toBeVisible();
      await expect(entry.tab('Published')).toBeVisible();
      await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
      await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
      await expect(entry.tab('Draft')).not.toBeDisabled();
      await expect(entry.tab('Published')).not.toBeDisabled();

      await entry.documentActionsButton.click();
      await expect(entry.documentAction('Unpublish')).not.toBeDisabled();
      await entry.documentAction('Unpublish').click();

      await new Notifications(page).dismiss('Unpublished document');

      await expect(entry.tab('Draft')).toBeVisible();
      await expect(entry.tab('Published')).toBeVisible();
      await expect(entry.tab('Draft')).toHaveAttribute('aria-selected', 'true');
      await expect(entry.tab('Published')).toHaveAttribute('aria-selected', 'false');
      await expect(entry.tab('Draft')).not.toBeDisabled();
      await expect(entry.tab('Published')).toBeDisabled();
    });

    test('as a user I want to add a component to a dynamic zone at a specific position', async ({
      page,
    }) => {
      await new Navigation(page).openContentManager('Shop');
      await new EditViewPage(page).waitFor('UK Shop');

      const dynamicZone = new DynamicZone(page);
      const components = dynamicZone.components;

      // There should be a dynamic zone with two components
      await expect(components).toHaveText([
        /product carousel/i,
        /content and image/i,
        /product carousel/i,
      ]);

      // Add components at specific locations (stable accordion labels, not nth indices):
      await dynamicZone.insert(/content and image/i, 'below', /product carousel/i);
      await expect(components).toHaveCount(4);

      await dynamicZone.insert(/product carousel - 23\/24 kits/i, 'above', /hero image/i);
      await expect(components).toHaveCount(5);

      await dynamicZone.insert(/product carousel - 23\/24 kits/i, 'below', /hero image/i);
      await expect(components).toHaveCount(6);

      // Make sure we get the desired components order
      await expect(components).toHaveText([
        /hero image/i,
        /product carousel/i,
        /hero image/i,
        /content and image/i,
        /product carousel/i,
        /product carousel/i,
      ]);
    });
  });
});
