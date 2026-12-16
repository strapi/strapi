import { expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage, RelationField } from '../../pages';

/**
 * A draft entry whose relation points at itself must keep that relation visible in the edit
 * view immediately after publishing, without a manual page refresh.
 *
 * Server-side persistence of self-referential relations on publish is covered by the API
 * integration tests (self-referential-relations.api-test.ts). This complements them at the UI
 * layer: the explicit reload at the end distinguishes a front-end cache/invalidation problem
 * (chip missing before reload, present after) from actual server-side data loss (missing in
 * both).
 */
test.describe('Self-referential relation - publish reflects in the admin without a refresh', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('a draft entry related to itself keeps the relation visible after publishing (no refresh)', async ({
    page,
  }) => {
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const related = new RelationField(page, 'related');

    // 1. Create a new Dog entry.
    await list.open('Dog');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('name').fill('Rex');

    // Save first so the entry exists and can be selected as its own relation target.
    await entry.saveAndWait();

    // 2. Point the "related" relation at the entry itself.
    await related.connect('Rex');

    // The self-relation chip is shown after selecting.
    const relationChip = related.relation('Rex');
    await expect(relationChip).toBeVisible();

    // Persist the self-relation on the draft.
    await entry.saveAndWait();
    await expect(relationChip).toBeVisible();

    // 3. Publish without reloading the page afterwards.
    await entry.publishAndWait();

    // The self-relation must stay visible without a manual refresh: a missing chip here
    // indicates a front-end cache/invalidation problem after publish.
    await expect(relationChip).toBeVisible();

    // After an explicit reload the relation must still be present, confirming it was persisted
    // server-side. If the chip is missing before this reload but present after, the defect is
    // front-end only; if it is missing in both, the relation was lost on the server.
    await page.reload();
    await entry.waitFor('Rex');
    await expect(relationChip).toBeVisible();
  });
});
