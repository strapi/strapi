import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { readScaffoldedConfig, scaffoldPlugin, type App } from '@strapi/tests-shared';

import { ENTERPRISE_PLUGINS_CONFIG } from '../tests/enterprise-plugins/plugins-config';

/**
 * A folder where npm installed Strapi plugins that don't come from this repo: the Enterprise
 * plugins, which `tests-next/ui/scripts/install-enterprise-plugins.sh` installs (see
 * docs/docs/contributing/03-testing/e2e/03-enterprise-plugins.md). Unset in every other run.
 */
export const EXTRA_PLUGINS_ENV_VAR = 'STRAPI_ENTERPRISE_PLUGINS_PATH';

/**
 * Set by the `e2e_enterprise_plugins` CI job: the run must enable the plugins and run the
 * `enterprise-plugins` domain. Without STRAPI_ENTERPRISE_PLUGINS_PATH global setup fails, and a
 * run where no test of the domain ran fails (setup/enterprise-plugins-reporter.ts), where any
 * other run skips the domain.
 */
export const REQUIRE_EXTRA_PLUGINS_ENV_VAR = 'TESTS_REQUIRE_ENTERPRISE_PLUGINS';

export const extraPluginsRequired = () => process.env[REQUIRE_EXTRA_PLUGINS_ENV_VAR] === 'true';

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
    if (extraPluginsRequired()) {
      throw new Error(
        `${REQUIRE_EXTRA_PLUGINS_ENV_VAR}=true but ${EXTRA_PLUGINS_ENV_VAR} is not set: install the Enterprise plugins first (tests-next/ui/scripts/install-enterprise-plugins.sh).`
      );
    }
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

/** Every file of a package, its own `node_modules` left out, in a stable order. */
const packageFiles = (dir: string): string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.name !== 'node_modules')
    .flatMap((entry) => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        return packageFiles(file);
      }
      return entry.isFile() ? [file] : [];
    })
    .sort();

/**
 * What the plugins bring to the admin bundle: their names, folders, versions and files, hashed by
 * content. prepareApp rebuilds the admin when it changes, for example when another version is
 * installed in the same folder.
 */
export const extraPluginsFingerprint = (plugins: ExtraPlugin[]): string => {
  if (plugins.length === 0) {
    return '';
  }
  const hash = createHash('sha256');
  for (const { name, dir } of [...plugins].sort((a, b) => a.name.localeCompare(b.name))) {
    const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    hash.update(`${name}@${version} ${dir}\n`);
    for (const file of packageFiles(dir)) {
      hash.update(`${path.relative(dir, file)}\n`);
      hash.update(fs.readFileSync(file));
    }
  }
  return hash.digest('hex');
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
