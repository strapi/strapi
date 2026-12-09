import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures';
import { TokenPage, TokensPage } from '../../pages';

const createAPIToken = async (page: Page, tokenName: string, duration: string, type: string) => {
  const token = new TokenPage(page, 'API');

  await page.goto('/admin');
  await new TokensPage(page, 'API').open();
  await new TokensPage(page, 'API').create();

  await token.fill({ name: tokenName, duration, type });
  await token.save();
  await expect(token.copyButton).toBeVisible();
};

test.describe('API Tokens', () => {
  // Each test creates a token: back to the snapshot before each one.
  test.use({ resetScope: 'test' });

  // Test token creation
  const testCases = [
    ['30-day Read-only token', '30 days', 'Read-only'],
    ['30-day full-access token', '30 days', 'Full access'],
    ['7-day token', '7 days', 'Full access'],
    ['90-day token', '90 days', 'Full access'],
    ['unlimited token', 'Unlimited', 'Full access'],
  ];
  for (const [name, duration, type] of testCases) {
    test(`A user should be able to create a ${name}`, async ({ page }) => {
      await createAPIToken(page, name, duration, type);
    });
  }

  test('Created tokens list page should be correct', async ({ page }) => {
    const tokens = new TokensPage(page, 'API');

    await createAPIToken(page, 'my test token', 'unlimited', 'Full access');
    await tokens.open();

    await expect(tokens.nameCell('my test token')).toBeVisible();
  });
});
