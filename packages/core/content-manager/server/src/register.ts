import type { Plugin } from '@strapi/types';
import customOrder from './custom-order';
import { createContentManagerConfigurationRenamer } from './services/configuration/rename-fields';

const register: Plugin.LoadedPlugin['register'] = async ({ strapi }) => {
  // Before user migrations run, so a generated rename migration can rewrite the
  // saved layouts and leave the old-to-new map for each admin's browser.
  strapi.db.schema.registerAttributeRenameHandler(
    createContentManagerConfigurationRenamer({ strapi })
  );

  await customOrder.register?.({ strapi });
};

export default register;
