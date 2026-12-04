import { expect, test } from '../../fixtures';
import { ReleaseDetailsPage } from '../../pages';

import { adminApi, createReleaseOfMatches } from './release-api';

const RELEASE_NAME = 'Matchday';

// One match the run publishes, and two without the required opponent, which it skips
const PUBLISHED = 'Will Kitman';
const SKIPPED = ['Nathan Shelley', 'Roy Kent'];

test.describe('Release page - skipped entries', { tag: '@ee' }, () => {
  // Its own matches and release, again before each test
  test.use({ resetScope: 'test', requires: { ee: ['cms-content-releases'] } });

  test.beforeEach(async ({ page, storageStates, seed }) => {
    const details = new ReleaseDetailsPage(page);
    const releaseId = await createReleaseOfMatches(adminApi(page, storageStates), seed, {
      name: RELEASE_NAME,
      releaseCondition: 'allow_partial',
      matches: [
        { kit_man: PUBLISHED, opponent: 'West Ham' },
        ...SKIPPED.map((kit_man) => ({ kit_man })),
      ],
    });

    await details.goto(releaseId);
    await details.publish();
    // Released partially: the page offers to carry the skipped entries over
    await expect(details.createFromSkippedButton).toBeVisible();
    await expect(details.publishButton).toBeHidden();
  });

  test('the page shows what the run did to each entry', async ({ page }) => {
    const details = new ReleaseDetailsPage(page);

    await expect(details.text('Released 1 of 3 entries')).toBeVisible();
    await expect(details.text('2 skipped')).toBeVisible();
    await expect(details.tab('All', 3)).toBeVisible();
    await expect(details.tab('Released', 1)).toBeVisible();
    await expect(details.tab('Skipped', 2)).toBeVisible();

    await expect(details.entryText(PUBLISHED, 'Done')).toBeVisible();
    for (const name of SKIPPED) {
      await expect(details.reasonButton(name, 'was skipped')).toBeVisible();
    }

    await expect(details.openEntryLink(SKIPPED[0])).toBeVisible();

    await details.reasonButton(SKIPPED[0], 'was skipped').click();
    // The status, and the reason beside it
    await expect(details.reasonText('Skipped')).toBeVisible();
    await expect(details.reasonText('Validation error')).toBeVisible();
    await expect(details.reasonText('Opponent')).toBeVisible();
    await expect(details.reasonEntryLink).toBeVisible();
    await details.closeReason();

    await details.tab('Skipped').click();
    await expect(page).toHaveURL(/filter=skipped/);
    for (const name of SKIPPED) {
      await expect(details.entryCell(name)).toBeVisible();
    }
    await expect(details.entryCell(PUBLISHED)).toHaveCount(0);
  });

  test('a user can create a new release from the entries a partial release skipped', async ({
    page,
  }) => {
    const details = new ReleaseDetailsPage(page);
    const drawer = await details.openSkippedEntriesDrawer();

    await expect(drawer.carriedOverHeading(2)).toBeVisible();
    await expect(drawer.entries).toHaveCount(2);
    for (const name of SKIPPED) {
      await expect(drawer.entry(name)).toBeVisible();
    }
    await expect(drawer.entry(PUBLISHED)).toHaveCount(0);
    await expect(drawer.nameInput).toHaveValue(`${RELEASE_NAME} - skipped entries`);
    await expect(drawer.releaseMode('Release all ready items')).toBeChecked();

    await drawer.noScheduleCheckbox.check();
    await drawer.createRelease();

    await expect(details.heading(`${RELEASE_NAME} - skipped entries`)).toBeVisible();
    for (const name of SKIPPED) {
      await expect(details.entryCell(name)).toBeVisible();
    }
    await expect(details.entryCell(PUBLISHED)).toHaveCount(0);
    // It is planned, so it can be published once its entries are fixed
    await expect(details.publishButton).toBeVisible();
  });

  test('an entry removed from the side panel is left out of the new release', async ({ page }) => {
    const details = new ReleaseDetailsPage(page);
    const [removed, kept] = SKIPPED;
    const drawer = await details.openSkippedEntriesDrawer();

    await drawer.removeEntry(removed);
    await expect(drawer.carriedOverHeading(1)).toBeVisible();

    await drawer.nameInput.fill('Matchday rematch');
    await drawer.noScheduleCheckbox.check();
    await drawer.createRelease();

    await expect(details.heading('Matchday rematch')).toBeVisible();
    await expect(details.entryCell(kept)).toBeVisible();
    await expect(details.entryCell(removed)).toHaveCount(0);
  });
});
