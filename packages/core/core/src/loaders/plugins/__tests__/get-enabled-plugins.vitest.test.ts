import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Core } from '@strapi/types';

import { getEnabledPlugins } from '../get-enabled-plugins';

const INTERNAL_PLUGINS = [
  'content-manager',
  'content-type-builder',
  'email',
  'upload',
  'i18n',
  'content-releases',
  'review-workflows',
];

const writeJson = (file: string, data: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
};

/**
 * An app laid out like an isolated install (pnpm's global virtual store): every package sees only
 * what it declares. The app declares `@strapi/strapi` and a plugin, `@strapi/strapi` declares the
 * internal plugins in its own node_modules, and none of them are resolvable from `@strapi/core`'s
 * location.
 */
const createApp = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-enabled-plugins-')));
  const strapiDir = path.join(root, 'node_modules', '@strapi', 'strapi');
  const pluginDir = path.join(root, 'node_modules', 'strapi-plugin-app-only');

  writeJson(path.join(root, 'package.json'), {
    name: 'app',
    dependencies: { '@strapi/strapi': '5.0.0', 'strapi-plugin-app-only': '1.0.0' },
  });
  writeJson(path.join(strapiDir, 'package.json'), { name: '@strapi/strapi', version: '5.0.0' });
  for (const name of INTERNAL_PLUGINS) {
    writeJson(path.join(strapiDir, 'node_modules', '@strapi', name, 'package.json'), {
      name: `@strapi/${name}`,
      version: '5.0.0',
      strapi: { kind: 'plugin', name },
    });
  }
  writeJson(path.join(pluginDir, 'package.json'), {
    name: 'strapi-plugin-app-only',
    version: '1.0.0',
    strapi: { kind: 'plugin', name: 'app-only' },
  });
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'config', 'plugins.js'),
    "module.exports = { 'app-only': { enabled: true } };"
  );

  return { root, strapiDir, pluginDir };
};

const writeUserPluginsConfig = (root: string, config: Record<string, unknown>) => {
  fs.writeFileSync(
    path.join(root, 'config', 'plugins.js'),
    `module.exports = ${JSON.stringify(config)};`
  );
};

const createStrapiStub = (root: string) =>
  ({
    dirs: { app: { root }, dist: { root, config: path.join(root, 'config') } },
    config: {
      get: (key: string, defaultValue?: unknown) =>
        key === 'info.dependencies'
          ? { '@strapi/strapi': '5.0.0', 'strapi-plugin-app-only': '1.0.0' }
          : defaultValue,
    },
  }) as unknown as Core.Strapi;

describe('getEnabledPlugins', () => {
  let app: ReturnType<typeof createApp>;
  const previousStrapi = global.strapi;

  beforeEach(() => {
    app = createApp();
    global.strapi = createStrapiStub(app.root);
  });

  afterEach(() => {
    global.strapi = previousStrapi;
    fs.rmSync(app.root, { recursive: true, force: true });
  });

  test('resolves the internal plugins from the app’s @strapi/strapi, not from @strapi/core', async () => {
    const plugins = await getEnabledPlugins(global.strapi);

    for (const name of INTERNAL_PLUGINS) {
      expect(plugins[name]).toMatchObject({
        enabled: true,
        pathToPlugin: path.join(app.strapiDir, 'node_modules', '@strapi', name),
      });
    }
  });

  test('resolves installed plugins from the app root, not from @strapi/core', async () => {
    const plugins = await getEnabledPlugins(global.strapi);

    expect(plugins['app-only']).toMatchObject({
      enabled: true,
      pathToPlugin: app.pluginDir,
      info: { name: 'app-only', packageName: 'strapi-plugin-app-only' },
    });
  });

  test('resolves a relative `resolve` to the plugin folder, even when its main is in a subfolder', async () => {
    const localDir = path.join(app.root, 'src', 'plugins', 'local');
    writeJson(path.join(localDir, 'package.json'), {
      name: 'local',
      main: './dist/server/index.js',
      strapi: { kind: 'plugin', name: 'local' },
    });
    fs.mkdirSync(path.join(localDir, 'dist', 'server'), { recursive: true });
    fs.writeFileSync(path.join(localDir, 'dist', 'server', 'index.js'), 'module.exports = {};');
    writeUserPluginsConfig(app.root, { local: { enabled: true, resolve: './src/plugins/local' } });

    const plugins = await getEnabledPlugins(global.strapi);

    expect(plugins.local).toMatchObject({
      enabled: true,
      pathToPlugin: localDir,
      info: { kind: 'plugin', name: 'local' },
    });
  });

  test('resolves a module `resolve` from the app root, not from @strapi/core', async () => {
    fs.writeFileSync(path.join(app.pluginDir, 'index.js'), 'module.exports = {};');
    writeUserPluginsConfig(app.root, {
      'app-only': { enabled: true, resolve: 'strapi-plugin-app-only' },
    });

    const plugins = await getEnabledPlugins(global.strapi);

    expect(plugins['app-only']).toMatchObject({ enabled: true, pathToPlugin: app.pluginDir });
  });

  test('resolves the internal plugins from the working directory when the app has no @strapi/strapi', async () => {
    const cwd = path.join(app.root, 'cwd');
    for (const name of INTERNAL_PLUGINS) {
      fs.cpSync(
        path.join(app.strapiDir, 'node_modules', '@strapi', name),
        path.join(cwd, 'node_modules', '@strapi', name),
        { recursive: true }
      );
    }
    fs.rmSync(app.strapiDir, { recursive: true, force: true });
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(cwd);

    try {
      const plugins = await getEnabledPlugins(global.strapi);

      for (const name of INTERNAL_PLUGINS) {
        expect(plugins[name]).toMatchObject({
          enabled: true,
          pathToPlugin: path.join(cwd, 'node_modules', '@strapi', name),
        });
      }
    } finally {
      cwdSpy.mockRestore();
    }
  });
});
