/**
 * The config of each Enterprise plugin in the ui app, by plugin name. Global setup enables the
 * plugins installed in STRAPI_ENTERPRISE_PLUGINS_PATH with it (setup/extra-plugins.ts).
 */

/** The OpenAI-compatible mock provider that the BYOK specs start (byok-mock-provider.ts). */
export const BYOK_MOCK_PROVIDER_PORT = 8900;
export const BYOK_TRANSLATIONS_MODEL = 'e2e-translations-model';
export const BYOK_CHAT_COMPLETIONS_PATH = '/v1/chat/completions';

export const ENTERPRISE_PLUGINS_CONFIG: Record<string, Record<string, unknown>> = {
  byok: {
    connection: {
      apiKey: 'e2e-mock-provider-api-key',
      baseURL: `http://127.0.0.1:${BYOK_MOCK_PROVIDER_PORT}/v1`,
    },
    models: {
      translations: BYOK_TRANSLATIONS_MODEL,
      mediaMetadata: 'e2e-media-metadata-model',
    },
  },
};
