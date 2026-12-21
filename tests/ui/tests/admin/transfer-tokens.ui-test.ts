import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures';
import { TokenPage, TokensPage } from '../../pages';

const createTransferToken = async (
  page: Page,
  tokenName: string,
  duration: string,
  type: string
) => {
  const token = new TokenPage(page, 'Transfer');

  await new TokensPage(page, 'Transfer').open();
  await new TokensPage(page, 'Transfer').create();

  await token.fill({ name: tokenName, duration, type });
  await token.save();

  await expect(token.copyNotice).toBeVisible();
  await expect(token.expiration).toBeVisible();
};

test.describe('Transfer Tokens', () => {
  // Each test creates a token: back to the snapshot before each one.
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  // Test token creation
  const testCases = [
    ['30-day push token', '30 days', 'Push'],
    ['30-day pull token', '30 days', 'Pull'],
    ['30-day full-access token', '30 days', 'Full access'],
    // if push+pull work generally that's good enough for e2e
    ['7-day token', '7 days', 'Full access'],
    ['90-day token', '90 days', 'Full access'],
    ['unlimited token', 'Unlimited', 'Full access'],
  ];
  for (const [name, duration, type] of testCases) {
    test(`A user should be able to create a ${name}`, async ({ page }) => {
      await createTransferToken(page, name, duration, type);
    });
  }

  test('Created tokens list page should be correct', async ({ page }) => {
    const tokens = new TokensPage(page, 'Transfer');

    await createTransferToken(page, 'my test token', 'unlimited', 'Full access');

    await tokens.open();

    const row = tokens.row('my test token');
    await expect(row).toBeVisible();

    // Check the time element within the specific row. The legacy test waited 1.1 s here so the
    // token was at least a second old ("NaN" was shown before, now fixed): under a second, the
    // panel shows "now", which is a valid relative time too.
    await expect(row.getByText(/^(now|\d+ (second|minute)s? ago)$/)).toBeVisible();
    // TODO: expand on this test, it could check edit and delete icons
  });
});
