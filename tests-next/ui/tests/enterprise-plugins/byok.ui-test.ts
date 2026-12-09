import { BASE_SEED, expect, test } from '../../fixtures';
import {
  EditViewPage,
  InternationalizationPage,
  ListViewPage,
  MediaLibrarySettingsPage,
  PluginsPage,
} from '../../pages';
import { EXTRA_PLUGINS_ENV_VAR } from '../../setup/extra-plugins';

import { startByokMockProvider, type ByokMockProvider } from './byok-mock-provider';
import { BYOK_CHAT_COMPLETIONS_PATH, BYOK_TRANSLATIONS_MODEL } from './plugins-config';

const SOURCE_COUNTRY_NAME = 'Germany';
const TRANSLATED_COUNTRY_NAME_BY_LOCALE = {
  fr: 'Allemagne',
  de: 'Deutschland',
  es: 'Alemania',
};

// Runs only where the Enterprise plugins are installed (the `e2e_enterprise_plugins` CI job). See
// docs/docs/contributing/03-testing/e2e/03-enterprise-plugins.md.
test.describe('BYOK plugin', { tag: '@ee' }, () => {
  test.skip(
    !process.env[EXTRA_PLUGINS_ENV_VAR],
    `${EXTRA_PLUGINS_ENV_VAR} is not set: the Enterprise plugins are not installed`
  );

  // Each test starts from the snapshot: the AI Translations setting is back off.
  test.use({ requires: { ee: ['cms-byok-ai'] }, resetScope: 'test' });

  let byokMockProvider: ByokMockProvider;

  test.beforeAll(async () => {
    byokMockProvider = await startByokMockProvider({
      localizations: Object.entries(TRANSLATED_COUNTRY_NAME_BY_LOCALE).map(([locale, name]) => ({
        locale,
        content: { name },
      })),
    });
  });

  test.afterAll(async () => {
    await byokMockProvider?.close();
  });

  test('Strapi loads the BYOK plugin', async ({ page }) => {
    const plugins = new PluginsPage(page);
    await plugins.goto();

    await expect(plugins.plugin('Bring your own AI key')).toBeVisible();
  });

  test('AI Translation and AI Media Library are available in their settings', async ({ page }) => {
    const internationalization = new InternationalizationPage(page);
    await internationalization.goto();
    await expect(internationalization.aiTranslationsHeading).toBeVisible();

    const mediaLibrary = new MediaLibrarySettingsPage(page);
    await mediaLibrary.goto();
    await expect(mediaLibrary.aiMetadataHeading).toBeVisible();
  });

  test('AI Translation fills the other locales with the reply of the BYOK provider', async ({
    page,
    seed,
  }) => {
    // The locales the translations go to.
    await seed({ locales: BASE_SEED.locales });

    const internationalization = new InternationalizationPage(page);
    await internationalization.goto();
    await internationalization.enableAiTranslations();
    await expect(internationalization.aiTranslationsToggle).toBeChecked();

    const list = new ListViewPage(page);
    await list.open('Country');
    await list.createEntry();
    const entry = new EditViewPage(page);
    await entry.textField('name').fill(SOURCE_COUNTRY_NAME);
    await entry.saveAndWait();

    await expect
      .poll(() => byokMockProvider.receivedRequests)
      .toContainEqual({ path: BYOK_CHAT_COMPLETIONS_PATH, model: BYOK_TRANSLATIONS_MODEL });

    await entry.switchLocale('Spanish (es)');

    // The translations are written in the background, after the save answers.
    await expect(async () => {
      await page.reload();
      await expect(entry.textField('name')).toHaveValue(TRANSLATED_COUNTRY_NAME_BY_LOCALE.es);
    }).toPass();
  });
});
