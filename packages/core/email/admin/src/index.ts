import { PERMISSIONS } from './constants';
import { prefixPluginTranslations } from './utils/prefixPluginTranslations';

import type { StrapiApp } from '@strapi/admin/strapi-admin';
import type { Plugin } from '@strapi/types';

const admin: Plugin.Config.AdminInput = {
  // TODO typing app in strapi/types as every plugin needs it
  register(app: StrapiApp) {
    // Create the email settings section
    app.addSettingsLink(
      {
        id: 'email',
        intlLabel: { id: 'email.SettingsNav.section-label', defaultMessage: 'Email Plugin' },
      },
      {
        intlLabel: {
          id: 'email.Settings.email.plugin.title',
          defaultMessage: 'Settings',
        },
        id: 'settings',
        to: 'email',
        Component: () =>
          import('./pages/Settings').then((mod) => ({
            default: mod.ProtectedSettingsPage,
          })),
        permissions: PERMISSIONS.settings,
      }
    );
    app.addSettingsLink('email', {
      intlLabel: {
        id: 'email.Settings.templates.title',
        defaultMessage: 'Templates',
      },
      id: 'templates',
      to: 'email/templates',
      Component: () =>
        import('./pages/Templates/TemplatesPage').then((mod) => ({
          default: mod.ProtectedTemplatesPage,
        })),
      permissions: PERMISSIONS.templatesRead,
      // The permission exists whether or not a template is registered; with none there is nothing
      // to list, so the link is left out
      shouldDisplay: async ({ get }) => {
        const { data } = await get<{ data: unknown[] }>('/email/templates');

        return data.data.length > 0;
      },
    });
    app.registerPlugin({
      id: 'email',
      name: 'email',
    });
  },
  bootstrap() {},
  async registerTrads({ locales }: { locales: string[] }) {
    const importedTrads = await Promise.all(
      locales.map((locale) => {
        return import(`./translations/${locale}.json`)
          .then(({ default: data }) => {
            return {
              data: prefixPluginTranslations(data, 'email'),
              locale,
            };
          })
          .catch(() => {
            return {
              data: {},
              locale,
            };
          });
      })
    );

    return Promise.resolve(importedTrads);
  },
};

// eslint-disable-next-line import/no-default-export
export default admin;
