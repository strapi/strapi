import { BASE_SEED, expect, test } from '../../fixtures';
import { Navigation, Notifications } from '../../components';
import { DraftRelationsDialog, EditViewPage, ListViewPage, RelationField } from '../../pages';
import { adminResponse } from '../../pages/responses';

test.describe('Publish with draft relations warning', () => {
  test.use({ seedPlan: BASE_SEED, resetScope: 'test' });

  test.beforeEach(async ({ page, seeded }) => {
    expect(seeded.entries.some(({ ref }) => ref === 'coach-beard')).toBe(true);
    await page.goto('/admin');
  });

  test('warns on publish with bidirectional M2M draft relations', async ({ page }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const authors = new RelationField(page, 'authors');
    const dialog = new DraftRelationsDialog(page);

    await list.open('Article');
    await list.createEntry();
    await entry.waitFor('Create an entry');

    await entry.textField('title').fill('Article with draft author');
    await authors.connect('Coach Beard', 'draft');
    await expect(entry.saveButton).toBeEnabled();

    await entry.publishButton.click();

    await expect(dialog.root).toBeVisible();
    await expect(dialog.text(/1 linked entry is still in draft/)).toBeVisible();
    await expect(dialog.appearsOnceLiveText).toBeVisible();
    await expect(dialog.publishButton).toBeVisible();

    await dialog.cancelButton.click();
    await expect(dialog.root).toBeHidden();
    await expect(entry.tab('Published')).toBeDisabled();
    await expect(authors.relation('Coach Beard')).toBeVisible();

    await entry.publishButton.click();
    await expect(dialog.root).toBeVisible();
    await dialog.publishButton.click();
    await new Notifications(page).dismiss('Published document');

    await expect(entry.tab('Published')).toBeEnabled();
    await entry.tab('Published').click();
    // Draft relation targets are not listed on the published read-only view.
    await expect(authors.relation('Coach Beard')).toBeHidden();

    await entry.tab('Draft').click();
    await expect(authors.relation('Coach Beard')).toBeVisible();
  });

  test('warns on publish with oneToMany draft relations in a dynamic zone', async ({ page }) => {
    const entry = new EditViewPage(page);
    const dialog = new DraftRelationsDialog(page);

    const counted = adminResponse(
      page,
      'GET',
      /^\/content-manager\/single-types\/api::shop\.shop\/actions\/countDraftRelations$/
    );
    await new Navigation(page).openContentManager('Shop');
    await entry.waitFor('UK Shop');
    await counted;

    await entry.toggleComponent('Product carousel - 23/24 kits');
    await new RelationField(page, 'products').connect('Nike Mens 23/24 Away Stadium Jersey');
    await expect(entry.saveButton).toBeEnabled();

    await entry.publishButton.click();
    await expect(dialog.root).toBeVisible();
    await expect(dialog.text(/This entry is related to 1 draft entry/)).toBeVisible();
    await expect(dialog.notIncludedText).toBeVisible();
    await expect(dialog.publishWithoutRelationsButton).toBeVisible();

    await dialog.cancelButton.click();
    await expect(dialog.root).toBeHidden();

    await entry.publishButton.click();
    await expect(dialog.root).toBeVisible();
    await dialog.publishWithoutRelationsButton.click();
    await new Notifications(page).dismiss('Published document');
  });
});
