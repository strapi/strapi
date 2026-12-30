import * as React from 'react';

import { darkTheme, lightTheme } from '@strapi/design-system';
import { Cloud, Clock, User, TrendUp } from '@strapi/icons';
import invariant from 'invariant';
import isFunction from 'lodash/isFunction';
import merge from 'lodash/merge';
import pick from 'lodash/pick';
import uniq from 'lodash/uniq';
import { RouterProvider } from 'react-router-dom';

import { ADMIN_PERMISSIONS_EE, AUDIT_LOGS_DEFAULT_PAGE_SIZE } from '../../ee/admin/src/constants';

import Logo from './assets/images/logo-strapi-2022.svg';
import { ADMIN_PERMISSIONS_CE, HOOKS } from './constants';
import { CustomFields } from './core/apis/CustomFields';
import { FormFields } from './core/apis/FormFields';
import { MainNav, type MainNavMenuArgs, type MainNavTintArgs } from './core/apis/MainNav';
import { Plugin, PluginConfig } from './core/apis/Plugin';
import { RBAC, RBACMiddleware } from './core/apis/rbac';
import { Router, StrapiAppSetting, UnloadedSettingsLink } from './core/apis/router';
import { Widgets, type WidgetArgs } from './core/apis/Widgets';
import { RootState, Store, configureStore } from './core/store/configure';
import { getBasename } from './core/utils/basename';
import { Handler, createHook } from './core/utils/createHook';
import {
  THEME_LOCAL_STORAGE_KEY,
  LANGUAGE_LOCAL_STORAGE_KEY,
  ThemeName,
  getStoredToken,
} from './reducer';
import { getInitialRoutes } from './router';
import { languageNativeNames } from './translations/languageNativeNames';
import { normalizeAdminLocale } from './translations/normalizeAdminLocale';
import { unstable_addRequestHeaders as addRequestHeaders } from './utils/getFetchClient';

import type { RequestHeadersProvider } from './utils/getFetchClient';
import type { ReducersMapObject, Middleware } from '@reduxjs/toolkit';
import type { DefaultTheme } from 'styled-components';

/**
 * Canonical admin locale codes mapped to legacy translation file names still
 * shipped by some plugins.
 */
const ADMIN_LOCALE_LEGACY_ALIASES: Record<string, string> = {
  da: 'dk',
};

const {
  INJECT_COLUMN_IN_SETTINGS_TABLE,
  INJECT_COLUMN_IN_TABLE,
  INJECT_LIST_VIEW_FILTERS,
  INJECT_SETTINGS_LIST_FILTERS,
  INJECT_COLUMN_IN_BULK_PUBLISH_TABLE,
  MUTATE_SELECTION_LABEL,
  MUTATE_COLLECTION_TYPES_LINKS,
  MUTATE_EDIT_VIEW_LAYOUT,
  MUTATE_SINGLE_TYPES_LINKS,
} = HOOKS;

interface StrapiAppConstructorArgs extends Partial<Pick<StrapiApp, 'appPlugins'>> {
  config?: {
    auth?: { logo: string };
    locales?: string[];
    menu?: { logo: string };
    notifications?: { releases: boolean };
    theme?: { light: DefaultTheme; dark: DefaultTheme };
    translations?: Record<string, Record<string, string>>;
    tutorials?: boolean;
  };
}

type Translation = { data: Record<string, string>; locale: string };
type Translations = Array<Translation>;

interface StrapiAppPlugin {
  bootstrap?: (
    args: Pick<StrapiApp, 'addSettingsLink' | 'addSettingsLinks' | 'getPlugin' | 'registerHook'>
  ) => void;
  register: (app: StrapiApp) => void;
  registerTrads?: (args: { locales: string[] }) => Promise<Translations>;
}

interface InjectionZoneComponent {
  Component: React.ComponentType;
  name: string;
  // TODO: in theory this could receive and forward any React component prop
  // but in practice there only seems to be once instance, where `slug` is
  // forwarded. The type needs to become either more generic or we disallow
  // prop spreading and offer a different way to access context data.
  slug: string;
}

interface Component {
  name: string;
  Component: React.ComponentType;
}

interface Field {
  type: string;
  Component: React.ComponentType;
}

interface Library {
  fields: Record<Field['type'], Field['Component']>;
  components: Record<Component['name'], Component['Component']>;
}

class StrapiApp {
  appPlugins: Record<string, StrapiAppPlugin>;
  plugins: Record<string, Plugin> = {};
  hooksDict: Record<string, ReturnType<typeof createHook>> = {};
  private warnedLegacyLocalePairs = new Set<string>();

  admin = {
    injectionZones: {},
  };

  translations: StrapiApp['configurations']['translations'] = {};

  configurations = {
    authLogo: Logo,
    locales: ['en'],
    menuLogo: Logo,
    notifications: { releases: true },
    themes: { light: lightTheme, dark: darkTheme },
    translations: {},
    tutorials: true,
  };

  /**
   * APIs
   */
  rbac = new RBAC();
  router: Router;
  library: Library = {
    components: {},
    fields: {},
  };
  middlewares: Array<() => Middleware<object, RootState>> = [];
  reducers: ReducersMapObject = {};
  store: Store | null = null;
  customFields = new CustomFields();
  widgets = new Widgets();
  unstable_mainNav = new MainNav();
  formFields = new FormFields();

  constructor({ config, appPlugins }: StrapiAppConstructorArgs = {}) {
    this.appPlugins = appPlugins || {};

    this.createCustomConfigurations(config ?? {});

    this.createHook(INJECT_COLUMN_IN_TABLE);
    this.createHook(INJECT_LIST_VIEW_FILTERS);
    this.createHook(INJECT_COLUMN_IN_SETTINGS_TABLE);
    this.createHook(INJECT_SETTINGS_LIST_FILTERS);
    this.createHook(INJECT_COLUMN_IN_BULK_PUBLISH_TABLE);
    this.createHook(MUTATE_SELECTION_LABEL);
    this.createHook(MUTATE_COLLECTION_TYPES_LINKS);
    this.createHook(MUTATE_SINGLE_TYPES_LINKS);
    this.createHook(MUTATE_EDIT_VIEW_LAYOUT);

    this.router = new Router(getInitialRoutes());
  }

  addComponents = (components: Component | Component[]) => {
    if (Array.isArray(components)) {
      components.map((comp) => {
        invariant(comp.Component, 'A Component must be provided');
        invariant(comp.name, 'A type must be provided');

        this.library.components[comp.name] = comp.Component;
      });
    } else {
      invariant(components.Component, 'A Component must be provided');
      invariant(components.name, 'A type must be provided');

      this.library.components[components.name] = components.Component;
    }
  };

  addFields = (fields: Field | Field[]) => {
    if (Array.isArray(fields)) {
      fields.map((field) => {
        invariant(field.Component, 'A Component must be provided');
        invariant(field.type, 'A type must be provided');

        this.library.fields[field.type] = field.Component;
      });
    } else {
      invariant(fields.Component, 'A Component must be provided');
      invariant(fields.type, 'A type must be provided');

      this.library.fields[fields.type] = fields.Component;
    }
  };

  addMiddlewares = (middlewares: StrapiApp['middlewares']) => {
    middlewares.forEach((middleware) => {
      this.middlewares.push(middleware);
    });
  };

  addRBACMiddleware = (m: RBACMiddleware | RBACMiddleware[]) => {
    if (Array.isArray(m)) {
      this.rbac.use(m);
    } else {
      this.rbac.use(m);
    }
  };

  addReducers = (reducers: ReducersMapObject) => {
    /**
     * TODO: when we upgrade to redux-toolkit@2 and we can also dynamically add middleware,
     * we'll deprecate these two APIs in favour of their hook counterparts.
     */
    Object.entries(reducers).forEach(([name, reducer]) => {
      this.reducers[name] = reducer;
    });
  };

  addMenuLink = (link: Parameters<typeof this.router.addMenuLink>[0]) =>
    this.router.addMenuLink(link);

  /**
   * Adds a menu at the bottom of the main navigation, above the profile menu. Core renders the
   * trigger and the menu, the plugin renders the items
   */
  unstable_addMainNavMenu = (menu: MainNavMenuArgs) => this.unstable_mainNav.addMenu(menu);

  /**
   * Tints the main navigation with the colour a component renders with `unstable_MainNavTint`, for
   * example the colour of the space the user works in. The first tint with a colour wins
   */
  unstable_addMainNavTint = (tint: MainNavTintArgs) => this.unstable_mainNav.addTint(tint);

  /**
   * @deprecated use `addSettingsLink` instead, it internally supports
   * adding multiple links at once.
   */
  addSettingsLinks = (sectionId: string, links: UnloadedSettingsLink[]) => {
    invariant(Array.isArray(links), 'TypeError expected links to be an array');

    this.router.addSettingsLink(sectionId, links);
  };

  /**
   * @deprecated use `addSettingsLink` instead, you can pass a section object to
   * create the section and links at the same time.
   */
  createSettingSection = (
    section: Pick<StrapiAppSetting, 'id' | 'intlLabel'>,
    links: UnloadedSettingsLink[]
  ) => this.router.addSettingsLink(section, links);

  /**
   * Register one or more settings links under an existing or new section.
   *
   * @param sectionId - Section id string, or section metadata to create a new section
   * @param link - A single link or an array of links to register
   */
  addSettingsLink = (
    sectionId: string | Pick<StrapiAppSetting, 'id' | 'intlLabel'>,
    link: UnloadedSettingsLink | UnloadedSettingsLink[]
  ): void => {
    this.router.addSettingsLink(sectionId, link);
  };

  /**
   * Adds headers to every request the admin sends to the Strapi server through its
   * fetch client and Media Library uploads, e.g. the space a browser tab works in.
   * The provider is called when a request starts, so it returns the current value;
   * a retry after a 401 reuses it. A provider cannot replace `Authorization`,
   * `Content-Type` or `Accept`. If a provider throws or returns an invalid header
   * name or value, the request fails with a `RequestHeadersError` instead of being
   * sent without the header. Auth and pre-login paths do not read the providers.
   * Unstable: the API can change in a minor release.
   *
   * @returns A function that removes the provider.
   */
  unstable_addRequestHeaders = (provider: RequestHeadersProvider): (() => void) =>
    addRequestHeaders(provider);

  async bootstrap(customBootstrap?: unknown) {
    Object.keys(this.appPlugins).forEach((plugin) => {
      const bootstrap = this.appPlugins[plugin].bootstrap;

      if (bootstrap) {
        bootstrap({
          addSettingsLink: this.addSettingsLink,
          addSettingsLinks: this.addSettingsLinks,
          getPlugin: this.getPlugin,
          registerHook: this.registerHook,
        });
      }
    });

    if (isFunction(customBootstrap)) {
      customBootstrap({
        addComponents: this.addComponents,
        addFields: this.addFields,
        addMenuLink: this.addMenuLink,
        addReducers: this.addReducers,
        addSettingsLink: this.addSettingsLink,
        addSettingsLinks: this.addSettingsLinks,
        getPlugin: this.getPlugin,
        registerHook: this.registerHook,
      });
    }
  }

  createCustomConfigurations = (customConfig: NonNullable<StrapiAppConstructorArgs['config']>) => {
    if (customConfig.locales) {
      const extraLocales =
        customConfig.locales
          ?.filter((loc) => loc !== 'en')
          .map((loc) => normalizeAdminLocale(loc)) || [];

      this.configurations.locales = uniq(['en', ...extraLocales]);

      // Locales that are not a key of `languageNativeNames` never reach the language dropdown.
      const supportedLocales = Object.keys(languageNativeNames);

      this.configurations.locales.forEach((locale) => {
        if (supportedLocales.includes(locale)) {
          return;
        }

        const similarLocale = supportedLocales.find(
          (supported) => supported.toLowerCase() === locale.toLowerCase()
        );

        console.warn(
          similarLocale
            ? `Admin locale "${locale}" is not supported and will be ignored. Did you mean "${similarLocale}"?`
            : `Admin locale "${locale}" is not supported by the admin panel and will be ignored, even if custom translations are provided.`
        );
      });
    }

    if (customConfig.auth?.logo) {
      this.configurations.authLogo = customConfig.auth.logo;
    }

    if (customConfig.menu?.logo) {
      this.configurations.menuLogo = customConfig.menu.logo;
    }

    if (customConfig.theme) {
      const darkTheme = customConfig.theme.dark;
      const lightTheme = customConfig.theme.light;

      if (!darkTheme && !lightTheme) {
        console.warn(
          `[deprecated] In future versions, Strapi will stop supporting this theme customization syntax. The theme configuration accepts a light and a dark key to customize each theme separately. See https://docs.strapi.io/developer-docs/latest/development/admin-customization.html#theme-extension.`.trim()
        );
        merge(this.configurations.themes.light, customConfig.theme);
      }

      if (lightTheme) merge(this.configurations.themes.light, lightTheme);

      if (darkTheme) merge(this.configurations.themes.dark, darkTheme);
    }

    if (customConfig.notifications?.releases !== undefined) {
      this.configurations.notifications.releases = customConfig.notifications.releases;
    }

    if (customConfig.tutorials !== undefined) {
      this.configurations.tutorials = customConfig.tutorials;
    }
  };

  createHook = (name: string) => {
    this.hooksDict[name] = createHook();
  };

  getAdminInjectedComponents = (
    moduleName: string,
    containerName: string,
    blockName: string
  ): InjectionZoneComponent[] => {
    try {
      // @ts-expect-error – we have a catch block so if you don't pass it correctly we still return an array.
      return this.admin.injectionZones[moduleName][containerName][blockName] || [];
    } catch (err) {
      console.error('Cannot get injected component', err);

      return [];
    }
  };

  getPlugin = (pluginId: PluginConfig['id']) => this.plugins[pluginId];

  async register(customRegister?: unknown) {
    const widgets: WidgetArgs[] = [
      {
        icon: User,
        title: {
          id: 'widget.profile.title',
          defaultMessage: 'Profile',
        },
        component: async () => {
          const { ProfileWidget } = await import('./components/Widgets');
          return ProfileWidget;
        },
        pluginId: 'admin',
        id: 'profile-info',
        link: {
          label: {
            id: 'global.profile.settings',
            defaultMessage: 'Profile settings',
          },
          href: '/me',
        },
      },
      {
        icon: TrendUp,
        title: {
          id: 'widget.key-statistics.title',
          defaultMessage: 'Project statistics',
        },
        component: async () => {
          const { KeyStatisticsWidget } = await import('./components/Widgets');
          return KeyStatisticsWidget;
        },
        pluginId: 'admin',
        id: 'key-statistics',
        roles: ['strapi-super-admin'],
      },
    ];

    if ('strapi-cloud' in this.appPlugins) {
      widgets.push({
        icon: Cloud,
        title: {
          id: 'widget.deploy-now.title',
          defaultMessage: 'Deploy',
        },
        component: async () => {
          const { DeployNowWidget } = await import('./components/Widgets');
          return DeployNowWidget;
        },
        pluginId: 'admin',
        id: 'deploy-now',
      });
    }

    this.widgets.register(widgets);

    Object.keys(this.appPlugins).forEach((plugin) => {
      this.appPlugins[plugin].register(this);
    });

    if (isFunction(customRegister)) {
      customRegister(this);
    }

    // Register Audit Logs widget at the end of the widgets array
    if (window.strapi.features.isEnabled(window.strapi.features.AUDIT_LOGS)) {
      this.widgets.register([
        {
          icon: Clock,
          title: {
            id: 'widget.last-activity.title',
            defaultMessage: 'Last activity',
          },
          component: async () => {
            const { AuditLogsWidget } =
              await import('../../ee/admin/src/components/AuditLogs/Widgets');
            return AuditLogsWidget;
          },
          pluginId: 'admin',
          id: 'audit-logs',
          link: {
            label: {
              id: 'widget.last-activity.link',
              defaultMessage: 'Open Audit Logs',
            },
            href: `/settings/audit-logs?pageSize=${AUDIT_LOGS_DEFAULT_PAGE_SIZE}&page=1&sort=date:DESC`,
          },
          permissions: [{ action: 'admin::audit-logs.read' }],
        },
      ]);
    }
  }

  private mergePluginTranslationsByCanonical(pluginTradsBatch: Translation[]) {
    return pluginTradsBatch.reduce<Record<string, Translation['data']>>((acc, current) => {
      const canonicalLocale = normalizeAdminLocale(current.locale);

      acc[canonicalLocale] = {
        ...(current.locale === canonicalLocale ? acc[canonicalLocale] : current.data),
        ...(current.locale === canonicalLocale ? current.data : acc[canonicalLocale]),
      };

      if (current.locale !== canonicalLocale && Object.keys(current.data).length > 0) {
        const deprecationKey = `${canonicalLocale}:${current.locale}`;

        if (!this.warnedLegacyLocalePairs.has(deprecationKey)) {
          this.warnedLegacyLocalePairs.add(deprecationKey);
          console.warn(
            `[deprecated] Admin locale "${current.locale}" is deprecated. Rename translation files to "${canonicalLocale}.json".`
          );
        }
      }

      return acc;
    }, {});
  }

  async loadAdminTrads() {
    const adminLocales = await Promise.all(
      this.configurations.locales.map(async (locale) => {
        try {
          const { default: data } = await import(`./translations/${locale}.js`);

          return { data, locale };
        } catch {
          try {
            const { default: data } = await import(`./translations/${locale}.json`);
            return { data, locale };
          } catch {
            return { data: null, locale };
          }
        }
      })
    );

    return adminLocales.reduce<{ [locale: string]: Record<string, string> }>((acc, current) => {
      if (current.data) {
        acc[current.locale] = current.data;
      }

      return acc;
    }, {});
  }

  /**
   * Load the application's translations and merged the custom translations
   * with the default ones.
   */
  async loadTrads(customTranslations: Record<string, Record<string, string>> = {}) {
    const normalizedCustomTranslations = Object.keys(customTranslations).reduce<
      Record<string, Record<string, string>>
    >((acc, key) => {
      const normalizedKey = normalizeAdminLocale(key);

      acc[normalizedKey] = {
        ...acc[normalizedKey],
        ...customTranslations[key],
      };

      return acc;
    }, {});

    const adminTranslations = await this.loadAdminTrads();
    const localesForPlugins = uniq(
      this.configurations.locales.flatMap((locale) => {
        const legacyLocale = ADMIN_LOCALE_LEGACY_ALIASES[locale];

        return legacyLocale ? [locale, legacyLocale] : [locale];
      })
    );

    const arrayOfPromises = Object.keys(this.appPlugins)
      .map((plugin) => {
        const registerTrads = this.appPlugins[plugin].registerTrads;

        if (registerTrads) {
          return registerTrads({ locales: localesForPlugins });
        }

        return null;
      })
      .filter((a) => a);

    const pluginsTrads = (await Promise.all(arrayOfPromises)) as Array<Translation[]>;
    const mergedTrads = pluginsTrads.reduce<{ [locale: string]: Translation['data'] }>(
      (acc, currentPluginTrads) => {
        const pluginTrads = this.mergePluginTranslationsByCanonical(currentPluginTrads);

        Object.keys(pluginTrads).forEach((locale) => {
          acc[locale] = { ...acc[locale], ...pluginTrads[locale] };
        });

        return acc;
      },
      {}
    );

    const translations = this.configurations.locales.reduce<{
      [locale: string]: Translation['data'];
    }>((acc, current) => {
      acc[current] = {
        ...adminTranslations[current],
        ...mergedTrads[current],
        ...normalizedCustomTranslations[current],
      };

      return acc;
    }, {});

    this.configurations.translations = translations;

    return Promise.resolve();
  }

  registerHook = (name: string, fn: Handler) => {
    invariant(
      this.hooksDict[name],
      `The hook ${name} is not defined. You are trying to register a hook that does not exist in the application.`
    );
    this.hooksDict[name].register(fn);
  };

  registerPlugin = (pluginConf: PluginConfig) => {
    const plugin = new Plugin(pluginConf);

    this.plugins[plugin.pluginId] = plugin;
  };

  runHookSeries = (name: string, asynchronous = false) =>
    asynchronous ? this.hooksDict[name].runSeriesAsync() : this.hooksDict[name].runSeries();

  runHookWaterfall = <T,>(name: string, initialValue: T, store?: Store) => {
    return this.hooksDict[name].runWaterfall(initialValue, store);
  };

  runHookParallel = (name: string) => this.hooksDict[name].runParallel();

  render() {
    this.unstable_mainNav.lock();

    const localeNames = pick(languageNativeNames, this.configurations.locales || []);
    const storedLocale = localStorage.getItem(LANGUAGE_LOCAL_STORAGE_KEY) || 'en';
    const locale = normalizeAdminLocale(storedLocale) as keyof typeof localeNames;

    this.store = configureStore(
      {
        admin_app: {
          permissions: merge({}, ADMIN_PERMISSIONS_CE, ADMIN_PERMISSIONS_EE),
          theme: {
            availableThemes: [],
            currentTheme: (localStorage.getItem(THEME_LOCAL_STORAGE_KEY) || 'system') as ThemeName,
          },
          language: {
            locale: localeNames[locale] ? locale : 'en',
            localeNames,
          },
          token: getStoredToken(),
        },
      },
      this.middlewares,
      this.reducers
    ) as Store;

    const router = this.router.createRouter(this, {
      basename: getBasename(),
    });

    return <RouterProvider router={router} />;
  }
}

export { StrapiApp };
export type { StrapiAppPlugin, StrapiAppConstructorArgs, InjectionZoneComponent };
