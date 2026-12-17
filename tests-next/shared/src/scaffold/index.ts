import fs from 'node:fs';
import path from 'node:path';

import { APP_NODE_ENV } from '../app/config';
import type { App } from '../app/generate';

/**
 * Scaffolders write content types, components and config into a generated app, before its
 * server starts: Strapi syncs them on boot, so a whole setup costs one boot instead of one per
 * step (the old builder in packages/utils/api-tests booted Strapi for each action).
 *
 * They are idempotent: scaffolding the same thing twice rewrites the same file. To change the
 * schema of a running server, scaffold then restart it.
 */

type Attributes = Record<string, Record<string, unknown>>;

export interface ContentTypeDefinition {
  /** Gives the uid `api::<singularName>.<singularName>`. */
  singularName: string;
  pluralName?: string;
  displayName?: string;
  description?: string;
  kind?: 'collectionType' | 'singleType';
  collectionName?: string;
  /** Default: false. */
  draftAndPublish?: boolean;
  /** The other schema options, for example `{ noStageAttribute: true }`. */
  options?: { draftAndPublish?: never } & Record<string, unknown>;
  /** For example `{ i18n: { localized: true } }`. */
  pluginOptions?: Record<string, unknown>;
  /** For example `{ attributes: { title: { hidden: true } } }` hides a field in the Content Manager. */
  config?: Record<string, unknown>;
  attributes: Attributes;
}

export interface ComponentDefinition {
  /** `<category>.<name>`, for example `default.address`. */
  uid: string;
  displayName?: string;
  description?: string;
  /** A Strapi design-system icon name, shown in the Content-Type Builder. */
  icon?: string;
  /** Default: `components_<category>_<name>s`. */
  collectionName?: string;
  attributes: Attributes;
}

const KEBAB_CASE = /^[a-z][a-z0-9-]*$/;

const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

const toTitle = (name: string) =>
  name
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

/**
 * Write a content type to `src/api/<name>`: its schema, and the core router, controller and
 * service, so its Content API routes exist. Returns its uid.
 */
export const scaffoldContentType = (app: App, definition: ContentTypeDefinition): string => {
  const {
    singularName,
    pluralName = `${singularName}s`,
    displayName = toTitle(singularName),
    description,
    kind = 'collectionType',
    collectionName = pluralName.replace(/-/g, '_'),
    draftAndPublish = false,
    options,
    pluginOptions = {},
    config,
    attributes,
  } = definition;

  if (!KEBAB_CASE.test(singularName) || !KEBAB_CASE.test(pluralName)) {
    throw new Error(`Content type names must be kebab-case: ${singularName}, ${pluralName}.`);
  }

  // The test plugin's routes live under /api/tests: a content type routed there (GET
  // /api/tests/:id) answers instead of them, and the server fails its edition check with a 403.
  if ((kind === 'singleType' ? singularName : pluralName) === 'tests') {
    throw new Error(
      `A content type routed at /api/tests hides the test plugin's routes: rename "${singularName}".`
    );
  }

  const uid = `api::${singularName}.${singularName}`;
  const apiDir = path.join(app.dir, 'src', 'api', singularName);

  writeJson(path.join(apiDir, 'content-types', singularName, 'schema.json'), {
    kind,
    collectionName,
    info: { singularName, pluralName, displayName, ...(description ? { description } : {}) },
    options: { ...options, draftAndPublish },
    pluginOptions,
    ...(config ? { config } : {}),
    attributes,
  });

  for (const [folder, factory] of [
    ['routes', 'createCoreRouter'],
    ['controllers', 'createCoreController'],
    ['services', 'createCoreService'],
  ]) {
    const file = path.join(apiDir, folder, `${singularName}.js`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `'use strict';\n\nconst { factories } = require('@strapi/strapi');\n\nmodule.exports = factories.${factory}(${JSON.stringify(uid)});\n`
    );
  }

  return uid;
};

/** Write a component to `src/components/<category>/<name>.json`. Returns its uid. */
export const scaffoldComponent = (app: App, definition: ComponentDefinition): string => {
  const { uid, description, icon, attributes } = definition;
  const [category, name, ...rest] = uid.split('.');

  if (
    !category ||
    !name ||
    rest.length > 0 ||
    !KEBAB_CASE.test(category) ||
    !KEBAB_CASE.test(name)
  ) {
    throw new Error(`Component uids are "<category>.<name>" in kebab-case, got "${uid}".`);
  }

  writeJson(path.join(app.dir, 'src', 'components', category, `${name}.json`), {
    collectionName:
      definition.collectionName ?? `components_${category}_${name}s`.replace(/-/g, '_'),
    info: {
      displayName: definition.displayName ?? toTitle(name),
      ...(description ? { description } : {}),
      ...(icon ? { icon } : {}),
    },
    options: {},
    attributes,
  });

  return uid;
};

type ConfigValue = Record<string, unknown>;

const isObject = (value: unknown): value is ConfigValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Deep merge where arrays and other values replace what was there. */
const merge = (target: ConfigValue, source: ConfigValue): ConfigValue => {
  const result: ConfigValue = { ...target };
  for (const [key, value] of Object.entries(source)) {
    result[key] = isObject(value) && isObject(result[key]) ? merge(result[key], value) : value;
  }
  return result;
};

const CONFIG_PREFIX = 'module.exports = ';

/** Read back what `scaffoldConfig` wrote for a config file, `{}` when nothing was. */
export const readScaffoldedConfig = (app: App, name: string): ConfigValue => {
  const file = path.join(app.dir, 'config', 'env', APP_NODE_ENV, `${name}.js`);
  if (!fs.existsSync(file)) {
    return {};
  }
  return JSON.parse(
    fs.readFileSync(file, 'utf8').slice(CONFIG_PREFIX.length).replace(/;\s*$/, '')
  ) as ConfigValue;
};

const REPLACE_MARKER = '// scaffoldConfig: the scaffolded values replace these.';

/**
 * Make the app's own `config/<name>.js` apply the scaffolded values itself, arrays replacing its
 * own. Strapi merges `config/env/<NODE_ENV>/<name>.js` over that file with `_.merge`, which
 * merges arrays index by index: `{ keys: ['only-key'] }` over four keys would keep the last
 * three. Once the base file holds the same arrays, that merge changes nothing. Done once per file.
 */
const applyScaffoldedConfigInBase = (app: App, name: string) => {
  const file = path.join(app.dir, 'config', `${name}.js`);
  if (!fs.existsSync(file)) {
    // Nothing to merge with but Strapi's defaults.
    return;
  }
  const source = fs.readFileSync(file, 'utf8');
  if (source.includes(REPLACE_MARKER)) {
    return;
  }
  const exports = source.match(/^module\.exports = /gm) ?? [];
  if (exports.length !== 1) {
    throw new Error(`Unexpected ${file}: cannot apply scaffolded config to it.`);
  }

  fs.writeFileSync(
    file,
    `${source.replace(/^module\.exports = /m, 'const generated = ')}
${REPLACE_MARKER}
const replace = (target, source) => {
  const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!isObject(target) || !isObject(source)) {
    return source;
  }
  const result = { ...target };
  for (const [key, value] of Object.entries(source)) {
    result[key] = key in target ? replace(target[key], value) : value;
  }
  return result;
};
module.exports = (context) =>
  replace(
    typeof generated === 'function' ? generated(context) : generated,
    require(${JSON.stringify(`./env/${APP_NODE_ENV}/${name}.js`)})
  );
`
  );
};

/**
 * Set config of the app, for example `scaffoldConfig(app, 'server', { app: { keys: ['a'] } })`
 * or `scaffoldConfig(app, 'features', { future: { experimental_firstPublishedAt: true } })`.
 *
 * Writes `config/env/<NODE_ENV>/<name>.js`, which Strapi merges over the generated
 * `config/<name>.js` (`.js` because Strapi reads `plugins` from a `.js` file only). Calls on the
 * same file merge. Arrays replace the app's own arrays in the config Strapi loads too: the
 * generated `config/<name>.js` (including `config/plugins.js`) is changed to apply the scaffolded
 * values, where Strapi alone would merge arrays index by index. A plugin's own default config
 * is not covered: Strapi still merges its default arrays into a scaffolded plugin array index by
 * index (`security: [{ apiKey: [] }]` over the documentation plugin's
 * `[{ bearerAuth: [] }]` loads as `[{ apiKey: [], bearerAuth: [] }]`).
 */
export const scaffoldConfig = (app: App, name: string, values: ConfigValue) => {
  if (!/^[a-z][a-zA-Z0-9]*$/.test(name)) {
    throw new Error(`Config file names are alphanumeric, got "${name}".`);
  }
  const file = path.join(app.dir, 'config', 'env', APP_NODE_ENV, `${name}.js`);
  const current = readScaffoldedConfig(app, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${CONFIG_PREFIX}${JSON.stringify(merge(current, values), null, 2)};\n`);
  applyScaffoldedConfigInBase(app, name);
};

export interface PluginDefinition {
  /** Default: true. */
  enabled?: boolean;
  config?: ConfigValue;
  /** Path of a local plugin. */
  resolve?: string;
}

/** Enable or configure a plugin (`config/env/<NODE_ENV>/plugins.js`). */
export const scaffoldPlugin = (
  app: App,
  name: string,
  { enabled = true, config, resolve }: PluginDefinition = {}
) => {
  scaffoldConfig(app, 'plugins', {
    [name]: { enabled, ...(config ? { config } : {}), ...(resolve ? { resolve } : {}) },
  });
};

/**
 * Add a package the repo has to the app's dependencies, as `yarn add` would, for example a
 * plugin of the monorepo: `scaffoldDependency(app, '@strapi/plugin-graphql')`. Strapi loads every
 * plugin the app's package.json depends on. Nothing is installed: the package resolves from the
 * repo root, at its workspace version.
 */
export const scaffoldDependency = (app: App, packageName: string) => {
  let manifest: string;
  try {
    manifest = require.resolve(`${packageName}/package.json`, { paths: [app.dir] });
  } catch {
    throw new Error(`${packageName} is not a package of the repo: cannot add it to ${app.name}.`);
  }
  const { version } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const file = path.join(app.dir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
  pkg.dependencies = { ...pkg.dependencies, [packageName]: version };
  fs.writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
};

export type GraphQLProviderName = 'yoga' | 'apollo' | 'http';

export interface GraphQLScaffoldOptions {
  /** GraphQL provider package to install and configure. Default: `'yoga'`. */
  provider?: GraphQLProviderName;
  /** Additional `plugin::graphql` config options (merged with `{ provider }`). */
  config?: ConfigValue;
}

/**
 * Enable `@strapi/plugin-graphql` with one of the official GraphQL providers (`yoga`, `apollo`,
 * `http`) and configure `config/env/<NODE_ENV>/plugins.js` accordingly.
 */
export const scaffoldGraphQL = (app: App, options: GraphQLScaffoldOptions = {}) => {
  const { provider = 'yoga', config = {} } = options;
  const packageName = `@strapi/provider-graphql-${provider}`;
  scaffoldDependency(app, '@strapi/plugin-graphql');
  scaffoldDependency(app, packageName);
  scaffoldPlugin(app, 'graphql', {
    config: {
      provider: packageName,
      ...config,
    },
  });
};
