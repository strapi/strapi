// no-code-e2e: scenario=tests-next/ui/scenarios/settings/create-api-token.md id=settings-create-api-token hash=6ccdb1d7a990
// Generated from tests-next/ui/scenarios/settings/create-api-token.md. Do not edit by hand: change the scenario instead.
import { expect, test } from '../../../fixtures';
import { TokenPage, TokensPage } from '../../../pages';

test.describe('Create a read-only API token', () => {
  test(
    'creates a read-only API token and shows it in the list',
    { tag: ['@extended'] },
    async ({ page }) => {
      const tokens = new TokensPage(page, 'API');
      const tokenPage = new TokenPage(page, 'API');

      await tokens.goto();
      await tokens.create();
      await tokenPage.fill({ name: 'PoC read-only', duration: 'Unlimited', type: 'Read-only' });
      await tokenPage.save();

      await expect(tokenPage.copyButton).toBeVisible();
      await expect(page.getByText(/^[0-9a-f]{64,}$/)).toBeVisible();

      await tokens.open();
      await expect(tokens.row('PoC read-only')).toBeVisible();

      await tokens.nameCell('PoC read-only').click();
      await expect(tokenPage.type).toHaveText('Read-only');
    }
  );
});
