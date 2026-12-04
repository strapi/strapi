import fs from 'node:fs';
import path from 'node:path';

import { readScaffoldedConfig, scaffoldPlugin, type App } from '@strapi/tests-shared';

import { ENTERPRISE_PLUGINS_CONFIG } from '../tests/enterprise-plugins/plugins-config';

/**
 * A folder where npm installed Strapi plugins that don't come from this repo: the Enterprise
 * plugins, which `tests/scripts/install-enterprise-plugins.sh` installs (see
 * docs/docs/contributing/03-testing/e2e/03-enterprise-plugins.md). Unset in every other run.
 */
export const EXTRA_PLUGINS_ENV_VAR = 'STRAPI_ENTERPRISE_PLUGINS_PATH';

export interface ExtraPlugin {
  /** The plugin's name in Strapi (`strapi.name` of its package.json). */
  name: string;
  /** The folder of its package. */
  dir: string;
}

/**
 * The Strapi plugins installed in `<STRAPI_ENTERPRISE_PLUGINS_PATH>/node_modules`, scoped packages
 * included, or none when the variable is unset.
 */
export const extraPlugins = (): ExtraPlugin[] => {
  const root = process.env[EXTRA_PLUGINS_ENV_VAR];
  if (!root) {
    return [];
  }
  const modules = path.resolve(root, 'node_modules');
  if (!fs.existsSync(modules)) {
    throw new Error(`${EXTRA_PLUGINS_ENV_VAR}=${root} has no node_modules folder.`);
  }
  const plugins = fs
    .readdirSync(modules)
    .flatMap((entry) => {
      const dir = path.join(modules, entry);
      return entry.startsWith('@')
        ? fs.readdirSync(dir).map((scoped) => path.join(dir, scoped))
        : [dir];
    })
    .flatMap((dir) => {
      const manifest = path.join(dir, 'package.json');
      if (!fs.existsSync(manifest)) {
        return [];
      }
      const { strapi } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      return strapi?.kind === 'plugin' && strapi.name ? [{ name: strapi.name, dir }] : [];
    });
  if (plugins.length === 0) {
    throw new Error(`${EXTRA_PLUGINS_ENV_VAR}=${root} has no Strapi plugin installed.`);
  }
  return plugins;
};

/**
 * The app enables a plugin, from a previous run, that this run doesn't have. A scaffolded plugin
 * can't be removed from the app's config, so the app must be generated again.
 */
export const hasOtherExtraPlugins = (app: App, plugins: ExtraPlugin[]): boolean => {
  const names = new Set(plugins.map(({ name }) => name));
  return Object.keys(readScaffoldedConfig(app, 'plugins')).some((name) => !names.has(name));
};

/** Enables the plugins in the app, each with its config from `ENTERPRISE_PLUGINS_CONFIG`. */
export const scaffoldExtraPlugins = (app: App, plugins: ExtraPlugin[]) => {
  for (const { name, dir } of plugins) {
    scaffoldPlugin(app, name, { resolve: dir, config: ENTERPRISE_PLUGINS_CONFIG[name] });
  }
};
