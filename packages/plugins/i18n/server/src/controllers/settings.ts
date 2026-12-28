import type { Modules } from '@strapi/types';

import { getService } from '../utils';
import validateSettings from '../validation/settings';

export default {
  async updateSettings(ctx: Modules.Http.HttpContext) {
    const {
      request: { body },
    } = ctx;

    const data = await validateSettings(body);

    await getService('settings').setSettings(data);

    ctx.body = { data };
  },

  async getSettings(ctx: Modules.Http.HttpContext) {
    const settings = await getService('settings').getSettings();

    ctx.body = {
      data: {
        ...settings,
        aiLocalizationsAvailable: getService('ai-translations').hasProvider(),
      },
    };
  },
};
