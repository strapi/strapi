import type { Page } from '@playwright/test';

import { expect, type SeedFixtures } from '../../fixtures';
import {
  BulkPublishModal,
  DraftRelationsDialog,
  EditViewPage,
  ListViewPage,
  RelationField,
} from '../../pages';

/**
 * Steps the draft-relations specs share: the `Relation lab` content type points to `Relation
 * target` with each kind of relation (setup/schema/content-types.ts), and publishing it warns
 * when a target is a draft.
 */

/** The bidirectional many-to-many field of `Relation lab`. */
export const BIDIRECTIONAL_M2M_LAB_FIELD = 'manyToManyBi';

export type DraftRelationsDialogVariant = 'm2m' | 'xToOne' | 'mixed';

/** Seeds `Relation target` entries: drafts, or published with `publish: true`. */
export const seedRelationTargets = async (
  seed: SeedFixtures['seed'],
  targets: Array<{ name: string; publish: boolean }>
) => {
  await seed({
    entries: targets.map(({ name, publish }) => ({
      uid: 'api::relation-target.relation-target',
      data: { name },
      status: publish ? ('published' as const) : ('draft' as const),
    })),
  });
};

/** Creates a `Relation lab` draft from the list view, and stays on its edit view. */
export const createRelationLab = async (page: Page, title: string) => {
  const list = new ListViewPage(page);
  const entry = new EditViewPage(page);

  await list.open('Relation lab');
  await list.createEntry();
  await entry.waitFor('Create an entry');
  await entry.textField('title').fill(title);
  await entry.saveAndWait();
};

/** Points a relation field of the open entry to a target, by its name and status. */
export const connectRelationTarget = async (
  page: Page,
  field: string,
  targetName: string,
  status: 'draft' | 'published'
) => {
  const relation = new RelationField(page, field);
  await relation.open();
  // One option only: the target, with the status the test expects.
  await expect(relation.option(targetName, status)).toHaveCount(1);
  await relation.option(targetName, status).click();
  // The form has the relation once its row shows: publish or save before, and it isn't sent.
  await expect(relation.relation(targetName)).toBeVisible();
};

/**
 * Clicks Publish and checks the draft-relations dialog opens with the text and buttons of its
 * variant (see DraftRelationsDialog), then cancels it.
 */
export const expectDraftRelationsDialog = async (
  page: Page,
  variant: DraftRelationsDialogVariant
) => {
  const dialog = new DraftRelationsDialog(page);

  await new EditViewPage(page).publishButton.click();
  await expect(dialog.root).toBeVisible();

  if (variant === 'm2m') {
    await expect(dialog.linkedDraftText).toBeVisible();
    await expect(dialog.publishButton).toBeVisible();
  } else if (variant === 'mixed') {
    await expect(dialog.notIncludedText).toBeVisible();
    await expect(dialog.manyToManyText).toBeVisible();
    await expect(dialog.publishWithoutRelationsButton).toBeVisible();
    await expect(dialog.publishButton).toBeHidden();
  } else {
    await expect(dialog.relatedDraftText).toBeVisible();
    await expect(dialog.publishWithoutRelationsButton).toBeVisible();
  }

  await dialog.cancelButton.click();
  await expect(dialog.root).toBeHidden();
};

/**
 * Clicks Publish and checks the entry is published at once: the `Published document`
 * notification shows, with no draft-relations dialog first.
 */
export const expectNoDraftRelationsDialog = async (page: Page) => {
  await new EditViewPage(page).publishAndWait();
  await expect(new DraftRelationsDialog(page).root).toBeHidden();
};

/**
 * Bulk publishes the selected entries of the list view up to the `Confirmation` dialog, and
 * leaves it open. Bulk publish always asks ("Are you sure…"); the draft-relations warning is a
 * paragraph of that dialog.
 */
export const openBulkPublishConfirmation = async (page: Page) => {
  const modal = new BulkPublishModal(page);

  await new ListViewPage(page).bulkPublish();
  await expect(modal.heading).toBeVisible();
  await modal.publishButton.click();
  await expect(new DraftRelationsDialog(page).root).toBeVisible();
};
