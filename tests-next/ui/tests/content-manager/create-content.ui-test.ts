import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures';
import { EditViewPage, ListViewPage } from '../../pages';
import { ComponentField } from '../../pages/content-manager/component-field';
import { DynamicZone } from '../../pages/content-manager/dynamic-zone';

/**
 * What a test fills in a new match: its own fields, and a player (`full_name`) in one of the
 * places a `match.player` component goes.
 */
interface MatchFields {
  opponent?: string;
  kit_man?: string;
  player?: { in: 'most_valuable_player' | 'lineup' | 'sections'; full_name: string };
}

test.describe('Adding content', () => {
  // The tests create matches of their own: no seed. Back to an empty database before each one.
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  /** Opens the create view of a match. */
  const createMatch = async (page: Page) => {
    const list = new ListViewPage(page);
    await list.open('Match');
    await list.createEntry();
    await new EditViewPage(page).waitFor('Create an entry');
  };

  const fillMatch = async (page: Page, fields: MatchFields) => {
    const entry = new EditViewPage(page);
    if (fields.player) {
      const { in: place, full_name: fullName } = fields.player;
      if (place === 'sections') {
        await new DynamicZone(page).addEmptyComponent('sections', 'Match', 'Player');
      } else {
        await new ComponentField(page, place).addEmptyEntry();
      }
      await entry.textField('full_name').fill(fullName);
    }
    if (fields.kit_man !== undefined) {
      await entry.textField('kit_man').fill(fields.kit_man);
    }
    if (fields.opponent !== undefined) {
      await entry.textField('opponent').fill(fields.opponent);
    }
  };

  test('I want to be able to save and publish content', async ({ page }) => {
    const entry = new EditViewPage(page);

    await createMatch(page);
    await fillMatch(page, { opponent: 'testname' });
    await expect(entry.saveButton).toBeEnabled();
    await entry.saveAndWait();
    await expect(entry.publishButton).toBeEnabled();
    await entry.publishAndWait();

    // validate that data has been created successfully by refreshing page and checking that each field still has the value
    await page.reload();
    await expect(entry.textField('opponent')).toHaveValue('testname');
  });

  test('I want to set component order when creating content', async ({ page }) => {
    const entry = new EditViewPage(page);
    const dynamicZone = new DynamicZone(page);

    await createMatch(page);
    await fillMatch(page, { opponent: 'testname' });
    await dynamicZone.addEmptyComponent('sections', 'Match', 'Player');
    await dynamicZone.textField(/player/i, 'full_name').fill('Roy Kent');
    await dynamicZone.addEmptyComponent('sections', 'Product', 'variations');
    await dynamicZone.textField(/variations/i, 'name').fill('Roy Kent Shirt Jersey');

    await dynamicZone.moveUp(/variations/i);

    // Save and verify fields exist
    await entry.saveAndWait();
    await page.reload();
    await expect(entry.textField('opponent')).toHaveValue('testname');

    // verify order of components
    await expect(dynamicZone.components).toHaveText([/variations/i, /player/i]);

    await dynamicZone.toggle(/player/i);
    await expect(dynamicZone.textField(/player/i, 'full_name')).toHaveValue('Roy Kent');
    await dynamicZone.toggle(/variations/i);
    await expect(dynamicZone.textField(/variations/i, 'name')).toHaveValue('Roy Kent Shirt Jersey');
  });

  const testCases: Array<{ description: string; fields: MatchFields; expectedError: string }> = [
    // Basic type tests
    {
      description: 'empty required text field (basic)',
      fields: { opponent: '', kit_man: 'Roy Kent' },
      expectedError: 'This value is required',
    },
    {
      description: 'invalid regexp text field (basic)',
      // Regex tests that richmond is not the opponent
      fields: { opponent: 'richmond' },
      expectedError: 'The value does not match the regex',
    },

    // Single component type tests
    {
      description: 'empty required text field (single component)',
      fields: { player: { in: 'most_valuable_player', full_name: '' }, opponent: 'West Ham' },
      expectedError: 'This value is required',
    },
    {
      description: 'invalid regexp text field (single component)',
      // Regex tests that nate is not the name
      fields: { player: { in: 'most_valuable_player', full_name: 'nate' }, opponent: 'West Ham' },
      expectedError: 'The value does not match the regex',
    },

    // repeatable component tests
    {
      description: 'empty required text field (repeatable component)',
      fields: { player: { in: 'lineup', full_name: '' }, opponent: 'West Ham' },
      expectedError: 'This value is required',
    },
    {
      description: 'invalid regexp text field (repeatable component)',
      // Regex tests that nate is not the name
      fields: { player: { in: 'lineup', full_name: 'nate' }, opponent: 'West Ham' },
      expectedError: 'The value does not match the regex',
    },

    // Dynamic Zone (dz) component tests
    {
      description: 'empty required text field (dz component)',
      fields: { player: { in: 'sections', full_name: '' }, opponent: 'West Ham' },
      expectedError: 'This value is required',
    },
    {
      description: 'invalid regexp text field (dz component)',
      fields: { player: { in: 'sections', full_name: 'nate' }, opponent: 'West Ham' },
      expectedError: 'The value does not match the regex',
    },
  ];

  for (const { description, fields, expectedError } of testCases) {
    test(`when I publish ${description} I see an error`, async ({ page }) => {
      const entry = new EditViewPage(page);

      await createMatch(page);
      await fillMatch(page, fields);
      await expect(entry.publishButton).toBeEnabled();
      await entry.publishButton.click();
      await expect(entry.fieldError(expectedError)).toBeVisible();
    });
  }
});
