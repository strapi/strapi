import type { IntlShape } from 'react-intl';

type TradOptions = Record<string, string>;

const prefixPluginTranslations = (trad: TradOptions, pluginId: string): TradOptions => {
  if (!pluginId) {
    throw new TypeError("pluginId can't be empty");
  }
  return Object.keys(trad).reduce((acc, current) => {
    acc[`${pluginId}.${current}`] = trad[current];
    return acc;
  }, {} as TradOptions);
};

const getTranslation = (id: string) => `content-manager.${id}`;

const getTranslationWithLegacyId = (
  messages: IntlShape['messages'],
  legacyId: string,
  fallbackId = getTranslation(legacyId)
) => (Object.hasOwn(messages, legacyId) ? legacyId : fallbackId);

export { getTranslation, getTranslationWithLegacyId, prefixPluginTranslations };
