import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ts from 'typescript';

import { generate } from '../../generators';
import { generatePluginDefinitions } from '../../generators/plugins';
import { createLogger } from '../../generators/utils';

// Jest's CommonJS VM cannot load Prettier's ESM implementation. Keep resolution,
// declaration generation, persistence and the TypeScript compiler real.
jest.mock('../../generators/utils', () => ({
  ...jest.requireActual('../../generators/utils'),
  format: async (content: string) => content,
}));

type Plugin = {
  enabled: boolean;
  pathToPlugin: string;
  packageInfo: { name: string };
  info: { packageName: string };
};

const modes = [
  { name: 'Node', module: 'CommonJS', moduleResolution: 'Node' },
  { name: 'Bundler', module: 'ESNext', moduleResolution: 'Bundler' },
  { name: 'NodeNext', module: 'NodeNext', moduleResolution: 'NodeNext' },
];

describe('Plugin declaration generation', () => {
  let appDir: string;
  let enabledPlugins: Record<string, Plugin>;
  let dependencies: Record<string, string>;
  let loadedPlugins: Record<string, object>;
  let temporaryDirectories: string[];

  const write = (filename: string, contents: string | object) => {
    const absolute = path.join(appDir, filename);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, typeof contents === 'string' ? contents : JSON.stringify(contents));
    return absolute;
  };

  const configure = ({ module, moduleResolution } = modes[0]) => {
    write('tsconfig.json', {
      compilerOptions: { module, moduleResolution, strict: true, noEmit: true, types: [] },
      include: ['src', 'types'],
    });
  };

  const install = (
    runtimeName: string,
    packageName: string,
    {
      alias = packageName,
      directory = `node_modules/${alias}`,
      legacy = true,
      serverTypes = true,
    } = {}
  ) => {
    const manifest = {
      name: packageName,
      exports: {
        './strapi-server': {
          ...(serverTypes ? { types: './dist/server/index.d.ts' } : {}),
          require: './dist/server/index.js',
          default: './dist/server/index.js',
        },
      },
      ...(legacy && serverTypes
        ? { typesVersions: { '*': { 'strapi-server': ['dist/server/index.d.ts'] } } }
        : {}),
    };
    write(`${directory}/package.json`, manifest);
    write(`${directory}/dist/server/index.js`, 'module.exports = {};');
    if (serverTypes) {
      write(
        `${directory}/dist/server/index.d.ts`,
        `export {}; declare global { namespace GeneratedPlugins { interface Contracts { '${runtimeName}': { enabled: true } } } }`
      );
    }
    const plugin = {
      enabled: true,
      pathToPlugin: path.join(appDir, directory),
      packageInfo: { name: packageName },
      info: { packageName },
    };
    enabledPlugins[runtimeName] = plugin;
    loadedPlugins[runtimeName] = {};
    dependencies[alias] = alias === packageName ? '1.0.0' : `npm:${packageName}@1.0.0`;
    return plugin;
  };

  const strapi = () => ({
    plugins: loadedPlugins,
    config: {
      get(key: string) {
        return key === 'enabledPlugins' ? enabledPlugins : dependencies;
      },
    },
  });

  const generatePlugins = () =>
    generatePluginDefinitions({
      strapi: strapi(),
      appDir,
      pwd: path.join(appDir, 'types/generated'),
      logger: createLogger({ silent: true }),
    });

  const expectTypecheck = (output: string, runtimeNames: string[]) => {
    write('types/generated/plugins.d.ts', output);
    write(
      'src/check.ts',
      runtimeNames
        .map(
          (name, index) =>
            `const check${index}: GeneratedPlugins.Contracts['${name}'] = { enabled: true };`
        )
        .join('\n')
    );
    const configPath = path.join(appDir, 'tsconfig.json');
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, appDir);
    const program = ts.createProgram(parsed.fileNames, parsed.options);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    expect(
      diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
    ).toEqual([]);
  };

  beforeEach(() => {
    appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-plugin-types-'));
    temporaryDirectories = [appDir];
    enabledPlugins = {};
    dependencies = {};
    loadedPlugins = {};
    write('package.json', { name: 'typegen-app', private: true });
    configure();
  });

  afterEach(() => {
    temporaryDirectories.forEach((directory) =>
      fs.rmSync(directory, { recursive: true, force: true })
    );
  });

  it.each(modes)(
    'loads server contracts through normal imports with $name resolution',
    async (mode) => {
      configure(mode);
      install('runtime-name', '@vendor/actual-package');

      const { output } = await generatePlugins();
      expect(output).toBe("import type {} from '@vendor/actual-package/strapi-server';\n");
      expect(output).not.toContain('strict-types');
      expectTypecheck(output, ['runtime-name']);
    }
  );

  it.each(modes)(
    'supports exports-only server declarations with $name resolution',
    async (mode) => {
      configure(mode);
      install('exported', '@vendor/exports-only', { legacy: false });

      const { output } = await generatePlugins();
      expect(output).toContain(
        mode.name === 'Node'
          ? '../../node_modules/@vendor/exports-only/dist/server/index.d.ts'
          : '@vendor/exports-only/strapi-server'
      );
      expectTypecheck(output, ['exported']);
    }
  );

  it('sorts and deduplicates imports independently of plugin declaration order', async () => {
    install('zebra', '@vendor/zebra');
    const alpha = install('alpha', '@vendor/alpha');
    enabledPlugins['another-alpha'] = alpha;
    loadedPlugins['another-alpha'] = {};

    const first = await generatePlugins();
    enabledPlugins = Object.fromEntries(Object.entries(enabledPlugins).reverse());
    const second = await generatePlugins();
    expect(second.output).toBe(first.output);
    expect(first.stats.plugins).toBe(2);
    expect(first.output).toBe(
      "import type {} from '@vendor/alpha/strapi-server';\nimport type {} from '@vendor/zebra/strapi-server';\n"
    );
  });

  it('uses the installed dependency alias instead of the package or runtime name', async () => {
    install('runtime-name', '@vendor/original', { alias: 'installed-alias' });

    const { output } = await generatePlugins();
    expect(output).toBe("import type {} from 'installed-alias/strapi-server';\n");
    expectTypecheck(output, ['runtime-name']);
  });

  it('honors resolver settings inherited from the app tsconfig', async () => {
    write('config/tsconfig.base.json', {
      compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] },
    });
    write('tsconfig.json', { extends: './config/tsconfig.base.json', include: ['src', 'types'] });
    install('inherited', '@vendor/inherited', { legacy: false });

    const { output } = await generatePlugins();
    expect(output).toBe("import type {} from '@vendor/inherited/strapi-server';\n");
    expectTypecheck(output, ['inherited']);
  });

  it.each(['commonjs', 'module'])(
    'loads ESM server declarations in a %s NodeNext app',
    async (type) => {
      configure(modes[2]);
      write('package.json', { name: 'typegen-app', type });
      const plugin = install('esm', '@vendor/esm', { legacy: false });
      const filename = path.join(plugin.pathToPlugin, 'package.json');
      const manifest = JSON.parse(fs.readFileSync(filename, 'utf8'));
      fs.writeFileSync(filename, JSON.stringify({ ...manifest, type: 'module' }));

      const { output } = await generatePlugins();
      expect(output).toBe("import type {} from '@vendor/esm/strapi-server';\n");
      expectTypecheck(output, ['esm']);
    }
  );

  it('keeps exports-only fallback imports inside symlinked node_modules', async () => {
    const plugin = install('linked', '@vendor/linked', { legacy: false });
    const external = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-plugin-install-'));
    temporaryDirectories.push(external);
    const installedPath = plugin.pathToPlugin;
    plugin.pathToPlugin = path.join(external, 'package');
    fs.renameSync(installedPath, plugin.pathToPlugin);
    fs.symlinkSync(plugin.pathToPlugin, installedPath, 'dir');

    const { output } = await generatePlugins();
    expect(output).toBe(
      "import type {} from '../../node_modules/@vendor/linked/dist/server/index.d.ts';\n"
    );
    expect(output).not.toContain(path.basename(external));
    expectTypecheck(output, ['linked']);
  });

  it('skips disabled, missing, admin-only and untyped server entries without importing package roots', async () => {
    install('disabled', 'disabled-plugin').enabled = false;
    const missing = install('missing', 'missing-plugin');
    fs.rmSync(missing.pathToPlugin, { recursive: true });
    install('admin-only', 'admin-only-plugin');
    delete loadedPlugins['admin-only'];
    install('untyped', 'untyped-plugin', { serverTypes: false });
    write('node_modules/untyped-plugin/package.json', {
      name: 'untyped-plugin',
      types: './admin.d.ts',
      main: './strapi-server.js',
    });
    write('node_modules/untyped-plugin/admin.d.ts', 'export type Admin = true;');
    write('node_modules/untyped-plugin/strapi-server.js', 'module.exports = {};');

    const { output, stats } = await generatePlugins();
    expect(output).toBe('export {};\n');
    expect(stats.plugins).toBe(0);
  });

  it.each([true, false])('supports configured local plugins with exports=%s', async (exports) => {
    const plugin = install('local', '@vendor/local', {
      directory: 'src/plugins/local',
      legacy: false,
    });
    dependencies = {};
    if (exports === false) {
      write('src/plugins/local/package.json', { name: '@vendor/local' });
      fs.copyFileSync(
        path.join(plugin.pathToPlugin, 'dist/server/index.d.ts'),
        path.join(plugin.pathToPlugin, 'strapi-server.d.ts')
      );
    }

    const { output } = await generatePlugins();
    expect(output).toContain(
      exports
        ? '../../src/plugins/local/dist/server/index.d.ts'
        : '../../src/plugins/local/strapi-server.d.ts'
    );
    expectTypecheck(output, ['local']);
  });

  it('skips plugins that @strapi/strapi/strict-types loads, whatever their store path', async () => {
    write('node_modules/@strapi/strapi/package.json', {
      name: '@strapi/strapi',
      exports: { './strict-types': { types: './strict-types.d.ts' } },
      typesVersions: { '*': { 'strict-types': ['strict-types.d.ts'] } },
    });
    write(
      'node_modules/@strapi/strapi/strict-types.d.ts',
      '/// <reference types="@strapi/types/strict" preserve="true" />\n' +
        '/// <reference types="@strapi/bundled/strapi-server" preserve="true" />\nexport {};\n'
    );
    dependencies['@strapi/strapi'] = '1.0.0';
    install('bundled', '@strapi/bundled', {
      directory: 'node_modules/.pnpm/@strapi+bundled@1.0.0_a1b2c3/node_modules/@strapi/bundled',
      legacy: false,
    });
    delete dependencies['@strapi/bundled'];
    install('local', '@vendor/local', { directory: 'src/plugins/local', legacy: false });
    delete dependencies['@vendor/local'];

    const { output, stats } = await generatePlugins();
    expect(output).toBe("import type {} from '../../src/plugins/local/dist/server/index.d.ts';\n");
    expect(output).not.toContain('.pnpm');
    expect(stats.plugins).toBe(1);
  });

  it.each([
    [
      'imports @strapi/strapi/strict-types',
      "import type {} from '@strapi/strapi/strict-types';\nexport {};\n",
    ],
    [
      'augments Strapi.Registries.Settings',
      'export {};\ndeclare global { namespace Strapi { namespace Registries { interface Settings { strict: true } } } }\n',
    ],
  ])('warns when a plugin server declaration %s', async (reason, declaration) => {
    const plugin = install('leaky', '@vendor/leaky');
    fs.writeFileSync(path.join(plugin.pathToPlugin, 'dist/server/index.d.ts'), declaration);
    const logger = createLogger({ silent: true });
    const warn = jest.spyOn(logger, 'warn');

    const { output } = await generatePluginDefinitions({
      strapi: strapi(),
      appDir,
      pwd: path.join(appDir, 'types/generated'),
      logger,
    });

    expect(output).toBe("import type {} from '@vendor/leaky/strapi-server';\n");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`leaky ${reason}`));
  });

  const settingsAugmentation =
    'export {};\ndeclare global { namespace Strapi { namespace Registries { interface Settings { strict: true } } } }\n';

  it.each([
    ['export * from', "export * from './types';\n"],
    ['export type * from', "export type * from './types';\n"],
    ['import type', "import type {} from './types/index';\nexport {};\n"],
  ])(
    'warns when a declaration the entry imports by %s augments Strapi.Registries.Settings',
    async (_form, entry) => {
      const plugin = install('leaky', '@vendor/leaky');
      fs.writeFileSync(path.join(plugin.pathToPlugin, 'dist/server/index.d.ts'), entry);
      fs.mkdirSync(path.join(plugin.pathToPlugin, 'dist/server/types'), { recursive: true });
      fs.writeFileSync(
        path.join(plugin.pathToPlugin, 'dist/server/types/index.d.ts'),
        settingsAugmentation
      );
      const logger = createLogger({ silent: true });
      const warn = jest.spyOn(logger, 'warn');

      await generatePluginDefinitions({
        strapi: strapi(),
        appDir,
        pwd: path.join(appDir, 'types/generated'),
        logger,
      });

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'leaky augments Strapi.Registries.Settings (in dist/server/types/index.d.ts)'
        )
      );
    }
  );

  it('reads each plugin declaration once when its relative imports form a cycle', async () => {
    install('cyclic', '@vendor/cyclic');
    write('node_modules/@vendor/cyclic/dist/server/index.d.ts', "export * from './a';\n");
    write('node_modules/@vendor/cyclic/dist/server/a.d.ts', "export * from './index';\n");
    const logger = createLogger({ silent: true });
    const warn = jest.spyOn(logger, 'warn');

    const { output } = await generatePluginDefinitions({
      strapi: strapi(),
      appDir,
      pwd: path.join(appDir, 'types/generated'),
      logger,
    });

    expect(output).toBe("import type {} from '@vendor/cyclic/strapi-server';\n");
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not read the declarations of another package a plugin declaration imports', async () => {
    install('plain', '@vendor/plain');
    write('node_modules/@vendor/plain/dist/server/index.d.ts', "export * from '@vendor/other';\n");
    write('node_modules/@vendor/other/package.json', {
      name: '@vendor/other',
      types: 'index.d.ts',
    });
    write('node_modules/@vendor/other/index.d.ts', settingsAugmentation);
    const logger = createLogger({ silent: true });
    const warn = jest.spyOn(logger, 'warn');

    await generatePluginDefinitions({
      strapi: strapi(),
      appDir,
      pwd: path.join(appDir, 'types/generated'),
      logger,
    });

    expect(warn).not.toHaveBeenCalled();
  });

  it('does not warn for plugin server declarations that only register contracts', async () => {
    install('plain', '@vendor/plain');
    const logger = createLogger({ silent: true });
    const warn = jest.spyOn(logger, 'warn');

    await generatePluginDefinitions({
      strapi: strapi(),
      appDir,
      pwd: path.join(appDir, 'types/generated'),
      logger,
    });

    expect(warn).not.toHaveBeenCalled();
  });

  describe('warns when a plugin declaration has relative imports that do not resolve', () => {
    // A plugin build that emits only the entry declaration, such as `@strapi/sdk-plugin` 6.0.1
    const installPartialBuild = () => {
      install('greeter', '@vendor/greeter');
      write(
        'node_modules/@vendor/greeter/dist/server/index.d.ts',
        "export * from './bootstrap';\nexport * from './config';\nexport type * from './types';\n"
      );
      write(
        'node_modules/@vendor/greeter/dist/server/types.d.ts',
        "export type * from './services';\nexport {};\n"
      );
    };

    const warningsOf = async () => {
      const logger = createLogger({ silent: true });
      const warn = jest.spyOn(logger, 'warn');

      const { output } = await generatePluginDefinitions({
        strapi: strapi(),
        appDir,
        pwd: path.join(appDir, 'types/generated'),
        logger,
      });

      return { output, warnings: warn.mock.calls.map((args) => args.join(' ')) };
    };

    it.each(modes)(
      'warns once, naming the plugin, each declaration and its missing imports, with $name resolution',
      async (mode) => {
        configure(mode);
        installPartialBuild();

        const { output, warnings } = await warningsOf();

        // The import is generated as before
        expect(output).toBe("import type {} from '@vendor/greeter/strapi-server';\n");
        expect(warnings).toEqual([
          'The server declaration of greeter imports modules that do not resolve, so the contracts ' +
            'they declare are missing and their lookups read as `unknown`: ' +
            'node_modules/@vendor/greeter/dist/server/index.d.ts imports ./bootstrap, ./config; ' +
            'node_modules/@vendor/greeter/dist/server/types.d.ts imports ./services. ' +
            'Report it to the plugin author.',
        ]);
      }
    );

    it('warns about the missing imports and the strict opt-in of the same plugin', async () => {
      installPartialBuild();
      write(
        'node_modules/@vendor/greeter/dist/server/types.d.ts',
        "import type {} from '@strapi/strapi/strict-types';\nexport {};\n"
      );

      const { warnings } = await warningsOf();

      expect(warnings).toEqual([
        expect.stringContaining(
          'greeter imports @strapi/strapi/strict-types (in dist/server/types.d.ts)'
        ),
        expect.stringContaining(
          'node_modules/@vendor/greeter/dist/server/index.d.ts imports ./bootstrap, ./config. '
        ),
      ]);
    });

    it('counts an import that resolves only to a JavaScript file as missing, with allowJs', async () => {
      write('tsconfig.json', {
        compilerOptions: {
          module: 'CommonJS',
          moduleResolution: 'Node',
          allowJs: true,
          strict: true,
          noEmit: true,
          types: [],
        },
        include: ['src', 'types'],
      });
      installPartialBuild();
      write('node_modules/@vendor/greeter/dist/server/bootstrap.js', 'module.exports = {};\n');
      write('node_modules/@vendor/greeter/dist/server/config/index.js', 'module.exports = {};\n');
      write('node_modules/@vendor/greeter/dist/server/services.js', 'module.exports = {};\n');

      const { warnings } = await warningsOf();

      expect(warnings).toEqual([
        expect.stringContaining(
          'node_modules/@vendor/greeter/dist/server/index.d.ts imports ./bootstrap, ./config; ' +
            'node_modules/@vendor/greeter/dist/server/types.d.ts imports ./services. '
        ),
      ]);
    });

    it('does not warn when every relative import of the declarations resolves', async () => {
      installPartialBuild();
      write('node_modules/@vendor/greeter/dist/server/bootstrap.d.ts', 'export {};\n');
      write('node_modules/@vendor/greeter/dist/server/config/index.d.ts', 'export {};\n');
      write('node_modules/@vendor/greeter/dist/server/services.d.ts', 'export {};\n');

      const { warnings } = await warningsOf();

      expect(warnings).toEqual([]);
    });
  });

  it('regenerates an empty module after the last typed plugin is removed', async () => {
    const plugin = install('removed', '@vendor/removed');
    const config = {
      strapi: strapi(),
      pwd: appDir,
      artifacts: { plugins: true },
      logger: { silent: true },
    };
    await generate(config);
    const outputPath = path.join(appDir, 'types/generated/plugins.d.ts');
    expect(fs.readFileSync(outputPath, 'utf8')).toContain('@vendor/removed/strapi-server');

    fs.rmSync(plugin.pathToPlugin, { recursive: true });
    await generate(config);
    expect(fs.readFileSync(outputPath, 'utf8')).toBe(
      '// Generated by Strapi, do not edit: type generation overwrites or removes this file.\nexport {};\n'
    );
  });

  it('reports invalid resolver configuration instead of generating with fallback options', async () => {
    write('tsconfig.json', { compilerOptions: { moduleResolution: 'invalid-mode' } });
    await expect(generatePlugins()).rejects.toThrow('moduleResolution');
  });

  it('reports a tsconfig that cannot be parsed', async () => {
    write('tsconfig.json', '{ "compilerOptions": ');
    await expect(generatePlugins()).rejects.toThrow(/expected/i);
  });

  it('resolves with CommonJS Node10 options when the app has no tsconfig', async () => {
    fs.rmSync(path.join(appDir, 'tsconfig.json'));
    install('exported', '@vendor/exports-only', { legacy: false });

    // Node10 ignores package exports, so the declaration is referenced by its path
    const { output } = await generatePlugins();
    expect(output).toBe(
      "import type {} from '../../node_modules/@vendor/exports-only/dist/server/index.d.ts';\n"
    );
  });

  it('defaults the app and output directories to the working directory', async () => {
    install('local', '@vendor/local', { directory: 'src/plugins/local', legacy: false });
    dependencies = {};
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(appDir);

    try {
      const { output } = await generatePluginDefinitions({
        strapi: strapi(),
        logger: createLogger({ silent: true }),
      });

      // Imported relative to `<cwd>/plugins.d.ts`
      expect(output).toBe("import type {} from './src/plugins/local/dist/server/index.d.ts';\n");
    } finally {
      cwd.mockRestore();
    }
  });

  it('skips an unscoped bundled plugin identified by its info package name', async () => {
    write('node_modules/@strapi/strapi/package.json', {
      name: '@strapi/strapi',
      exports: { './strict-types': { types: './strict-types.d.ts' } },
      typesVersions: { '*': { 'strict-types': ['strict-types.d.ts'] } },
    });
    write(
      'node_modules/@strapi/strapi/strict-types.d.ts',
      '/// <reference types="bundled-plugin/strapi-server" preserve="true" />\nexport {};\n'
    );
    dependencies['@strapi/strapi'] = '1.0.0';
    const bundled: { packageInfo?: unknown } = install('bundled', 'bundled-plugin');
    delete bundled.packageInfo;

    const { output, stats } = await generatePlugins();
    expect(output).toBe('export {};\n');
    expect(stats.plugins).toBe(0);
  });

  const failReading = (suffix: string) => {
    const readFile = ts.sys.readFile;
    return jest
      .spyOn(ts.sys, 'readFile')
      .mockImplementation((filename, encoding) =>
        filename.endsWith(suffix) ? undefined : readFile(filename, encoding)
      );
  };

  it('imports a plugin that @strapi/strapi/strict-types names when that file cannot be read', async () => {
    write('node_modules/@strapi/strapi/package.json', {
      name: '@strapi/strapi',
      exports: { './strict-types': { types: './strict-types.d.ts' } },
      typesVersions: { '*': { 'strict-types': ['strict-types.d.ts'] } },
    });
    write(
      'node_modules/@strapi/strapi/strict-types.d.ts',
      '/// <reference types="bundled-plugin/strapi-server" preserve="true" />\nexport {};\n'
    );
    dependencies['@strapi/strapi'] = '1.0.0';
    install('bundled', 'bundled-plugin');
    const readFile = failReading('/@strapi/strapi/strict-types.d.ts');

    try {
      const { output, stats } = await generatePlugins();
      expect(output).toBe("import type {} from 'bundled-plugin/strapi-server';\n");
      expect(stats.plugins).toBe(1);
    } finally {
      readFile.mockRestore();
    }
  });

  it('imports without a warning a plugin server declaration that cannot be read', async () => {
    const plugin = install('unreadable', '@vendor/unreadable');
    fs.writeFileSync(
      path.join(plugin.pathToPlugin, 'dist/server/index.d.ts'),
      "import type {} from '@strapi/strapi/strict-types';\nexport {};\n"
    );
    const logger = createLogger({ silent: true });
    const warn = jest.spyOn(logger, 'warn');
    const readFile = failReading('/@vendor/unreadable/dist/server/index.d.ts');

    try {
      const { output } = await generatePluginDefinitions({
        strapi: strapi(),
        appDir,
        pwd: path.join(appDir, 'types/generated'),
        logger,
      });
      expect(output).toBe("import type {} from '@vendor/unreadable/strapi-server';\n");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      readFile.mockRestore();
    }
  });

  it('identifies declarations by their resolved path when the host has no realpath', async () => {
    const zebra = install('zebra', '@vendor/zebra');
    enabledPlugins['another-zebra'] = zebra;
    loadedPlugins['another-zebra'] = {};
    install('local', '@vendor/local', { directory: 'src/plugins/local', legacy: false });
    delete dependencies['@vendor/local'];
    const { realpath } = ts.sys;
    ts.sys.realpath = undefined;

    try {
      const { output, stats } = await generatePlugins();
      expect(output).toBe(
        "import type {} from '../../src/plugins/local/dist/server/index.d.ts';\nimport type {} from '@vendor/zebra/strapi-server';\n"
      );
      expect(stats.plugins).toBe(2);
    } finally {
      ts.sys.realpath = realpath;
    }
  });

  it('skips a fallback declaration whose relative import the app resolves to another file', async () => {
    write('tsconfig.json', {
      compilerOptions: {
        module: 'CommonJS',
        moduleResolution: 'Node',
        moduleSuffixes: ['.ios', ''],
        types: [],
      },
    });
    const plugin = install('suffixed', '@vendor/suffixed', { legacy: false });
    write(
      path.relative(appDir, path.join(plugin.pathToPlugin, 'dist/server/index.ios.d.ts')),
      'export {};'
    );

    // Node10 ignores package exports, and the app resolves the relative import of
    // `dist/server/index.d.ts` to `dist/server/index.ios.d.ts`
    const { output, stats } = await generatePlugins();
    expect(output).toBe('export {};\n');
    expect(stats.plugins).toBe(0);
  });
});
