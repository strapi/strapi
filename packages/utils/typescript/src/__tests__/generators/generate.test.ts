import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import fse from 'fs-extra';

import { generate } from '../../generators';
import { format, pathExists } from '../../generators/utils';

const mockPrettierFormat = jest.fn();

jest.mock('prettier', () => ({
  resolveConfigFile: jest.fn().mockResolvedValue(null),
  resolveConfig: jest.fn().mockResolvedValue({}),
  format: (...args: unknown[]) => mockPrettierFormat(...args),
}));

const createStrapi = () => ({
  contentTypes: {
    'api::article.article': {
      uid: 'api::article.article',
      modelType: 'contentType',
      kind: 'collectionType',
      info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
      options: {},
      attributes: { title: { type: 'string' } },
    },
  },
  components: {
    'default.seo': {
      uid: 'default.seo',
      modelType: 'component',
      category: 'default',
      info: { displayName: 'SEO' },
      options: {},
      attributes: { metaTitle: { type: 'string' } },
    },
  },
});

// The strict generators format through `format`: the tests of the strict artifacts set what it
// returns. `formatOrWarn` (content-types, components) keeps the actual `format`, so the mocked
// prettier above.
jest.mock('../../generators/utils', () => ({
  ...jest.requireActual('../../generators/utils'),
  format: jest.fn(async (content: string) => content),
}));

describe('generate', () => {
  let pwd: string;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  const generatedFile = (filename: string) => path.join(pwd, 'types', 'generated', filename);

  beforeEach(async () => {
    pwd = await fse.mkdtemp(path.join(os.tmpdir(), 'strapi-typegen-'));
    mockPrettierFormat.mockReset();
    jest.spyOn(console, 'info').mockImplementation(() => {});
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    error = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fse.remove(pwd);
  });

  test('writes the formatted definitions', async () => {
    mockPrettierFormat.mockImplementation(async (content: string) => `// formatted\n${content}`);

    await generate({
      strapi: createStrapi(),
      pwd,
      artifacts: { contentTypes: true, components: true },
    });

    expect(await fse.readFile(generatedFile('contentTypes.d.ts'), 'utf8')).toMatch(
      /^\/\/ formatted\n/
    );
    expect(await fse.readFile(generatedFile('components.d.ts'), 'utf8')).toMatch(
      /^\/\/ formatted\n/
    );
    expect(warn).not.toHaveBeenCalled();
  });

  test('writes the definitions unformatted and warns once per file when formatting throws', async () => {
    mockPrettierFormat.mockRejectedValue(new Error('a prettier plugin failed'));

    await generate({
      strapi: createStrapi(),
      pwd,
      artifacts: { contentTypes: true, components: true },
    });

    const contentTypes = await fse.readFile(generatedFile('contentTypes.d.ts'), 'utf8');
    const components = await fse.readFile(generatedFile('components.d.ts'), 'utf8');

    expect(contentTypes).toContain('interface ApiArticleArticle');
    expect(components).toContain('interface DefaultSeo');

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/contentTypes\.d\.ts.*a prettier plugin failed/)
    );
    expect(warn).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/components\.d\.ts.*a prettier plugin failed/)
    );
    expect(error).not.toHaveBeenCalled();
  });

  test('reports which definitions were written unformatted', async () => {
    mockPrettierFormat.mockImplementation(async (content: string) => {
      if (content.includes('ApiArticleArticle')) {
        throw new Error('a prettier plugin failed');
      }

      return content;
    });

    const reports = await generate({
      strapi: createStrapi(),
      pwd,
      logger: { silent: true },
      artifacts: { contentTypes: true, components: true },
    });

    expect(reports.contentTypes.formatted).toBe(false);
    expect(reports.components.formatted).toBe(true);
  });

  test('keeps the message of a non-Error formatting failure', async () => {
    mockPrettierFormat.mockRejectedValue({ message: 'plugin failed' });

    await generate({ strapi: createStrapi(), pwd, artifacts: { contentTypes: true } });

    expect(warn).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('plugin failed'));
  });

  test('rejects and writes no file when a generator fails for another reason', async () => {
    mockPrettierFormat.mockImplementation(async (content: string) => content);
    // The second generator fails, so the first one has already run: no file may be saved yet
    const strapi = {
      contentTypes: createStrapi().contentTypes,
      get components(): never {
        throw new Error('invalid schema');
      },
    };

    await expect(
      generate({
        strapi,
        pwd,
        logger: { silent: true },
        artifacts: { contentTypes: true, components: true },
      })
    ).rejects.toThrow(/components.*invalid schema/);

    expect(await fse.pathExists(generatedFile('contentTypes.d.ts'))).toBe(false);
    expect(await fse.pathExists(generatedFile('components.d.ts'))).toBe(false);
  });

  test('rejects when a definitions file cannot be saved, after saving the files before it', async () => {
    mockPrettierFormat.mockImplementation(async (content: string) => content);
    // A directory in place of the file makes writeFile fail with EISDIR
    await fse.ensureDir(generatedFile('components.d.ts'));

    const result = generate({
      strapi: createStrapi(),
      pwd,
      logger: { silent: true },
      artifacts: { contentTypes: true, components: true },
    });

    await expect(result).rejects.toThrow(/Failed to save components types/);
    await expect(result).rejects.toHaveProperty('cause.code', 'EISDIR');
    expect(await fse.readFile(generatedFile('contentTypes.d.ts'), 'utf8')).toContain(
      'interface ApiArticleArticle'
    );
  });
});

const outputFile = async (file: string, content: string) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
};

describe('generate with the strict types artifacts', () => {
  const roots: string[] = [];

  beforeEach(() => {
    mockPrettierFormat.mockImplementation(async (content: string) => content);
    jest.mocked(format).mockImplementation(async (content: string) => content);
  });

  const createApp = async (generated: Record<string, string> = {}) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'strapi-typegen-'));
    roots.push(root);

    for (const [file, content] of Object.entries(generated)) {
      await outputFile(path.join(root, 'types', 'generated', file), content);
    }

    const strapi = {
      dirs: { app: { api: path.join(root, 'src', 'api') } },
      services: {},
      controllers: {},
      policies: {},
      middlewares: {},
      contentTypes: {},
      components: {},
      config: { get: (_path: string, fallback?: unknown) => fallback },
    };

    return {
      root,
      strapi,
      generated: (file: string) => path.join(root, 'types', 'generated', file),
    };
  };

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
  });

  test('writes the strict opt-in when the artifact is enabled', async () => {
    const { root, strapi, generated } = await createApp();

    await generate({ strapi, pwd: root, artifacts: { strict: true }, logger: { silent: true } });

    expect(await fs.readFile(generated('strict.d.ts'), 'utf8')).toContain(
      "import type {} from '@strapi/strapi/strict-types';"
    );
  });

  test('writes the services, controllers, policies and middlewares as .ts files with a lint header', async () => {
    const { root, strapi, generated } = await createApp();

    await generate({
      strapi,
      pwd: root,
      artifacts: { services: true, controllers: true, policies: true, middlewares: true },
      logger: { silent: true },
    });

    expect((await fs.readdir(path.join(root, 'types', 'generated'))).sort()).toEqual([
      'controllers.ts',
      'middlewares.ts',
      'policies.ts',
      'services.ts',
    ]);
    for (const file of ['services.ts', 'controllers.ts', 'policies.ts', 'middlewares.ts']) {
      expect(await fs.readFile(generated(file), 'utf8')).toMatch(
        /^\/\* eslint-disable \*\/\n\/\* oxlint-disable \*\/\n/
      );
    }
  });

  // `getTypeArtifacts` in @strapi/strapi, for each value of `typescript.strictTypes`
  const artifactsFor = (strict: boolean) => ({
    contentTypes: true,
    components: true,
    plugins: strict,
    services: strict,
    controllers: strict,
    policies: strict,
    middlewares: strict,
    strict,
  });

  test('removes the strict files it generated when strict types are turned off', async () => {
    const { root, strapi } = await createApp();
    const listFiles = async () => (await fs.readdir(path.join(root, 'types', 'generated'))).sort();

    await generate({
      strapi,
      pwd: root,
      artifacts: artifactsFor(true),
      logger: { silent: true },
    });
    expect(await listFiles()).toEqual([
      'components.d.ts',
      'contentTypes.d.ts',
      'controllers.ts',
      'middlewares.ts',
      'plugins.d.ts',
      'policies.ts',
      'services.ts',
      'strict.d.ts',
    ]);

    await generate({
      strapi,
      pwd: root,
      artifacts: artifactsFor(false),
      logger: { silent: true },
    });
    expect(await listFiles()).toEqual(['components.d.ts', 'contentTypes.d.ts']);
  });

  test('removes a generated file whose line endings and spacing changed', async () => {
    const { root, strapi, generated } = await createApp();
    await generate({ strapi, pwd: root, artifacts: { services: true }, logger: { silent: true } });
    const content = await fs.readFile(generated('services.ts'), 'utf8');
    await fs.writeFile(generated('services.ts'), `\r\n${content.replaceAll('\n', '\r\n')}`);

    await generate({ strapi, pwd: root, artifacts: { services: false }, logger: { silent: true } });

    expect(await pathExists(generated('services.ts'))).toBe(false);
  });

  test('keeps hand-written files named like a strict file when strict types are off', async () => {
    const handWritten = {
      'plugins.d.ts': "import type {} from '@vendor/plugin/strapi-server';\n",
      'services.ts': 'export {};\n',
      'services.d.ts': 'export {};\n',
      'controllers.ts': '/* eslint-disable */\n/* oxlint-disable */\nexport {};\n',
      'controllers.d.ts': 'export {};\n',
      'policies.ts': '',
      'policies.d.ts': 'export {};\n',
      'middlewares.ts': 'export {};\n',
      'middlewares.d.ts': 'export {};\n',
      'strict.d.ts': "import type {} from '@strapi/strapi/strict-types';\n",
    };
    const { root, strapi, generated } = await createApp(handWritten);

    await generate({
      strapi,
      pwd: root,
      artifacts: artifactsFor(false),
      logger: { silent: true },
    });

    for (const [file, content] of Object.entries(handWritten)) {
      expect(await fs.readFile(generated(file), 'utf8')).toBe(content);
    }
  });

  test('keeps hand-written .d.ts files next to the .ts files it generates', async () => {
    const files = ['services.d.ts', 'controllers.d.ts', 'policies.d.ts', 'middlewares.d.ts'];
    const { root, strapi, generated } = await createApp(
      Object.fromEntries(files.map((file) => [file, 'export {};\n']))
    );

    await generate({
      strapi,
      pwd: root,
      artifacts: artifactsFor(true),
      logger: { silent: true },
    });

    for (const file of files) {
      expect(await fs.readFile(generated(file), 'utf8')).toBe('export {};\n');
    }
  });

  test('with strict types off, writes only the content-types and components files', async () => {
    const { root, strapi } = await createApp();

    await generate({
      strapi,
      pwd: root,
      artifacts: artifactsFor(false),
      logger: { silent: true },
    });

    expect((await fs.readdir(path.join(root, 'types', 'generated'))).sort()).toEqual([
      'components.d.ts',
      'contentTypes.d.ts',
    ]);
  });

  test('toggling strict types rewrites the schema registries in the same files', async () => {
    const { root, strapi, generated } = await createApp();
    strapi.contentTypes = {
      'api::article.article': {
        uid: 'api::article.article',
        modelType: 'contentType',
        kind: 'collectionType',
        info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
        attributes: {},
      },
    };
    strapi.components = {
      'shared.seo': {
        uid: 'shared.seo',
        modelType: 'component',
        category: 'shared',
        info: { displayName: 'Seo' },
        attributes: {},
      },
    };

    const run = (strict: boolean) =>
      generate({
        strapi,
        pwd: root,
        artifacts: { contentTypes: true, components: true, strict },
        logger: { silent: true },
      });

    await run(true);
    for (const file of ['contentTypes.d.ts', 'components.d.ts']) {
      const content = await fs.readFile(generated(file), 'utf8');
      expect(content).toContain('declare global');
      expect(content).toContain('namespace Public');
    }

    await run(false);
    for (const file of ['contentTypes.d.ts', 'components.d.ts']) {
      const content = await fs.readFile(generated(file), 'utf8');
      expect(content).toContain("declare module '@strapi/strapi'");
      expect(content).toContain('namespace Public');
      expect(content).not.toContain('declare global');
    }
  });

  test('leaves artifacts that are neither enabled nor disabled untouched', async () => {
    const { root, strapi, generated } = await createApp({ 'services.ts': '// keep' });

    await generate({ strapi, pwd: root, artifacts: { strict: true }, logger: { silent: true } });

    expect(await fs.readFile(generated('services.ts'), 'utf8')).toBe('// keep');
  });

  test('logs the error, stops removing disabled artifacts and rejects when a removal fails', async () => {
    const { root, strapi, generated } = await createApp({ 'controllers.ts': '// stale' });
    // A directory at the artifact path makes the non-recursive removal fail
    await fs.mkdir(generated('services.ts'), { recursive: true });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    const consoleInfo = jest.spyOn(console, 'info').mockImplementation(() => {});

    try {
      await expect(
        generate({
          strapi,
          pwd: root,
          artifacts: { services: false, controllers: false },
          logger: { silent: false },
        })
      ).rejects.toThrow(/^Failed to remove services types from the filesystem: /);

      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError.mock.calls[0].join(' ')).toMatch(
        /An error occurred while removing .*services.* types from the filesystem: .+\. Stopping the type generation/
      );
      // The generation exits before it reaches the next disabled artifact
      expect(await fs.readFile(generated('controllers.ts'), 'utf8')).toBe('// stale');
    } finally {
      consoleError.mockRestore();
      consoleInfo.mockRestore();
    }
  });

  test('disabling an artifact that was never generated is a no-op', async () => {
    const { root, strapi } = await createApp();

    const reports = await generate({
      strapi,
      pwd: root,
      artifacts: { services: false },
      logger: { silent: true },
    });

    expect(reports).toEqual({});
    expect(await pathExists(path.join(root, 'types', 'generated'))).toBe(false);
  });

  describe('warns when the application program leaves the strict files out', () => {
    // `getTypeArtifacts` in @strapi/strapi with `typescript.strictTypes`
    const strictArtifacts = (strict: boolean) => ({
      contentTypes: true,
      components: true,
      plugins: strict,
      services: strict,
      controllers: strict,
      policies: strict,
      middlewares: strict,
      strict,
    });

    const generateWithTsconfig = async (tsconfig: Record<string, unknown>, strict: boolean) => {
      const { root, strapi } = await createApp();
      await outputFile(path.join(root, 'src', 'index.ts'), 'export default {};\n');
      await outputFile(path.join(root, 'tsconfig.json'), JSON.stringify(tsconfig));
      const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const consoleInfo = jest.spyOn(console, 'info').mockImplementation(() => {});

      try {
        await generate({
          strapi,
          pwd: root,
          artifacts: strictArtifacts(strict),
          logger: { silent: false },
        });

        return {
          root,
          warnings: consoleWarn.mock.calls.map((call) => call.join(' ')),
          files: (await fs.readdir(path.join(root, 'types', 'generated'))).sort(),
        };
      } finally {
        consoleWarn.mockRestore();
        consoleInfo.mockRestore();
      }
    };

    const excluding = { include: ['./', './**/*.ts'], exclude: ['types/generated/**'] };

    test('warns once with strict types and a tsconfig that excludes types/generated', async () => {
      const { warnings, files } = await generateWithTsconfig(excluding, true);

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(
        'typescript.strictTypes is on, but tsconfig.json leaves out types/generated/plugins.d.ts, ' +
          'types/generated/services.ts, types/generated/controllers.ts, ' +
          'types/generated/policies.ts, types/generated/middlewares.ts, ' +
          'types/generated/strict.d.ts.'
      );
      // A warning, not a failure: every file is still written
      expect(files).toEqual([
        'components.d.ts',
        'contentTypes.d.ts',
        'controllers.ts',
        'middlewares.ts',
        'plugins.d.ts',
        'policies.ts',
        'services.ts',
        'strict.d.ts',
      ]);
    });

    test('does not warn with strict types off', async () => {
      const { warnings } = await generateWithTsconfig(excluding, false);

      expect(warnings).toEqual([]);
    });

    test('does not warn when the tsconfig includes the generated files', async () => {
      const { warnings } = await generateWithTsconfig({ include: ['./', './**/*.ts'] }, true);

      expect(warnings).toEqual([]);
    });

    // For callers that run `generate` silently, such as `strapi develop`
    describe('onWarning', () => {
      // Booted with a license whose features `typescript.licensedFeatures` does not list
      const withLicenseMismatch = (strapi: Awaited<ReturnType<typeof createApp>>['strapi']) =>
        Object.assign(strapi, {
          ee: { isEE: true, features: { list: () => [{ name: 'sso' }] } },
        });

      const generateSilently = async (tsconfig: Record<string, unknown>, strict: boolean) => {
        const { root, strapi } = await createApp();
        await outputFile(path.join(root, 'src', 'index.ts'), 'export default {};\n');
        await outputFile(path.join(root, 'tsconfig.json'), JSON.stringify(tsconfig));
        const onWarning = jest.fn();

        await generate({
          strapi: withLicenseMismatch(strapi),
          pwd: root,
          artifacts: strictArtifacts(strict),
          logger: { silent: true },
          onWarning,
        });

        return onWarning.mock.calls.map(([message]) => message);
      };

      test('receives every warning of the generation, also when the logger is silent', async () => {
        const warnings = await generateSilently(excluding, true);

        expect(warnings).toEqual([
          expect.stringMatching(
            /^The license Strapi booted with includes license features that config\.typescript\.licensedFeatures does not list: licensed, sso\./
          ),
          expect.stringMatching(
            /^typescript\.strictTypes is on, but tsconfig\.json leaves out types\/generated\/plugins\.d\.ts/
          ),
        ]);
      });

      test('receives the warnings that a visible logger prints', async () => {
        const { root, strapi } = await createApp();
        await outputFile(path.join(root, 'src', 'index.ts'), 'export default {};\n');
        await outputFile(path.join(root, 'tsconfig.json'), JSON.stringify(excluding));
        const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const consoleInfo = jest.spyOn(console, 'info').mockImplementation(() => {});
        const onWarning = jest.fn();

        try {
          await generate({
            strapi: withLicenseMismatch(strapi),
            pwd: root,
            artifacts: strictArtifacts(true),
            logger: { silent: false },
            onWarning,
          });

          // The console line is the `[WARN]` prefix, then the message
          expect(consoleWarn.mock.calls.map(([, ...message]) => message.join(' '))).toEqual(
            onWarning.mock.calls.map(([message]) => message)
          );
          expect(onWarning).toHaveBeenCalledTimes(2);
        } finally {
          consoleWarn.mockRestore();
          consoleInfo.mockRestore();
        }
      });

      test('is not called when nothing warns', async () => {
        const { root, strapi } = await createApp();
        const onWarning = jest.fn();

        await generate({
          strapi,
          pwd: root,
          artifacts: strictArtifacts(true),
          logger: { silent: true },
          onWarning,
        });

        expect(onWarning).not.toHaveBeenCalled();
      });
    });
  });

  describe('with strict types, when the project formatter throws on a generated file', () => {
    // `getTypeArtifacts` in @strapi/strapi with `typescript.strictTypes` on
    const strictArtifacts = {
      contentTypes: true,
      components: true,
      plugins: true,
      services: true,
      controllers: true,
      policies: true,
      middlewares: true,
      strict: true,
    };

    // The error `@trivago/prettier-plugin-sort-imports` 5.2.2 throws on `typeof import('./x.js')`,
    // which only the strict generators emit
    const PLUGIN_ERROR = "Cannot read properties of undefined (reading 'type')";

    const generateWithThrowingFormatter = async () => {
      const { root, strapi, generated } = await createApp();
      await outputFile(
        path.join(root, 'src', 'api', 'article', 'services', 'article.ts'),
        'export default () => ({ find: () => "ok" });\n'
      );
      await outputFile(
        path.join(root, 'src', 'api', 'article', 'controllers', 'article.ts'),
        'export default () => ({ find: () => "ok" });\n'
      );
      strapi.services = { 'api::article.article': {} };
      strapi.controllers = { 'api::article.article': {} };

      jest.mocked(format).mockImplementation(async (content: string) => {
        if (content.includes('typeof import(') === true) {
          throw new TypeError(PLUGIN_ERROR);
        }

        return content;
      });
      const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      const consoleInfo = jest.spyOn(console, 'info').mockImplementation(() => {});

      try {
        await generate({
          strapi,
          pwd: root,
          artifacts: strictArtifacts,
          logger: { silent: false },
        });

        return {
          generated,
          warnings: consoleWarn.mock.calls.map((call) => call.join(' ')),
          errors: consoleError.mock.calls.map((call) => call.join(' ')),
          files: (await fs.readdir(path.join(root, 'types', 'generated'))).sort(),
        };
      } finally {
        jest.mocked(format).mockImplementation(async (content: string) => content);
        consoleWarn.mockRestore();
        consoleError.mockRestore();
        consoleInfo.mockRestore();
      }
    };

    test('writes every strict file, the ones it could not format unformatted', async () => {
      const { generated, errors, files } = await generateWithThrowingFormatter();

      expect(errors).toEqual([]);
      expect(files).toEqual([
        'components.d.ts',
        'contentTypes.d.ts',
        'controllers.ts',
        'middlewares.ts',
        'plugins.d.ts',
        'policies.ts',
        'services.ts',
        'strict.d.ts',
      ]);
      expect(await fs.readFile(generated('services.ts'), 'utf8')).toContain(
        "typeof import('../../src/api/article/services/article.js')"
      );
      expect(await fs.readFile(generated('controllers.ts'), 'utf8')).toContain(
        "typeof import('../../src/api/article/controllers/article.js')"
      );
    });

    test('warns once for each file it could not format, with the formatter error', async () => {
      const { warnings } = await generateWithThrowingFormatter();

      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toContain(
        `Could not format types/generated/services.ts, it is written unformatted: ${PLUGIN_ERROR}. ` +
          "Check the plugins of the project's Prettier config."
      );
      expect(warnings[1]).toContain(
        `Could not format types/generated/controllers.ts, it is written unformatted: ${PLUGIN_ERROR}.`
      );
    });
  });

  describe('when the generation fails', () => {
    // An invalid `typescript.licensedFeatures` makes the `strict` generator throw
    const createFailingApp = async () => {
      const app = await createApp();
      app.strapi.config = {
        get: (key: string, fallback?: unknown) =>
          key === 'typescript.licensedFeatures' ? 'review-workflows' : fallback,
      };
      await outputFile(path.join(app.root, 'src', 'index.ts'), 'export default {};\n');
      await outputFile(
        path.join(app.root, 'tsconfig.json'),
        JSON.stringify({ include: ['./', './**/*.ts'], exclude: ['types/generated/**'] })
      );

      return app;
    };

    const artifacts = { contentTypes: true, components: true, services: true, strict: true };

    test('rejects with the reason, also when the logger is silent', async () => {
      const { root, strapi } = await createFailingApp();

      await expect(
        generate({ strapi, pwd: root, artifacts, logger: { silent: true } })
      ).rejects.toThrow(
        'Failed to generate types for strict: Invalid config.typescript.licensedFeatures value: ' +
          '"review-workflows". Expected an array of license feature names.'
      );
    });

    // The tsconfig excludes types/generated, but the strict files were never written
    test('does not warn about the strict files it did not write', async () => {
      const { root, strapi } = await createFailingApp();
      const onWarning = jest.fn();

      await expect(
        generate({ strapi, pwd: root, artifacts, logger: { silent: true }, onWarning })
      ).rejects.toThrow(/^Failed to generate types for strict: /);

      expect(onWarning).not.toHaveBeenCalled();
    });
  });

  describe('reads `allowJs` from the application tsconfig, else its jsconfig', () => {
    // A JS service is typed from the JS file itself only with `allowJs`
    const generateWithConfigs = async (configs: Record<string, string>) => {
      const { root, strapi, generated } = await createApp();
      await outputFile(
        path.join(root, 'src', 'api', 'legacy', 'services', 'legacy.js'),
        'module.exports = () => ({ ping: () => "pong" });'
      );
      for (const [file, content] of Object.entries(configs)) {
        await outputFile(path.join(root, file), content);
      }
      strapi.services = { 'api::legacy.legacy': {} };

      await generate({
        strapi,
        pwd: root,
        artifacts: { services: true },
        logger: { silent: true },
      });

      return fs.readFile(generated('services.ts'), 'utf8');
    };

    const typedFromJs =
      "'api::legacy.legacy': ServiceInstance<{ default: typeof import('../../src/api/legacy/services/legacy.js') }>";
    const normalize = (output: string) => output.replace(/\s+/g, ' ').replace(/;/g, '');

    test('types a JS source from the JS file when the tsconfig enables it', async () => {
      const output = await generateWithConfigs({
        'tsconfig.json': JSON.stringify({ compilerOptions: { allowJs: true }, include: ['src'] }),
      });

      expect(normalize(output)).toContain(typedFromJs);
    });

    // A JavaScript application has a jsconfig and no tsconfig (create-strapi-app JS templates)
    test.each([
      ['enables it', JSON.stringify({ compilerOptions: { allowJs: true, checkJs: true } })],
      // TypeScript enables `allowJs` by default in a jsconfig
      ['does not set it', JSON.stringify({ compilerOptions: { checkJs: true } })],
    ])(
      'types a JS source from the JS file when there is no tsconfig and the jsconfig %s',
      async (_, jsconfig) => {
        const output = await generateWithConfigs({ 'jsconfig.json': jsconfig });

        expect(normalize(output)).toContain(typedFromJs);
      }
    );

    test('reads the tsconfig rather than the jsconfig when the application has both', async () => {
      const output = await generateWithConfigs({
        'tsconfig.json': JSON.stringify({ include: ['src'] }),
        'jsconfig.json': JSON.stringify({ compilerOptions: { allowJs: true } }),
      });

      expect(output).toContain("'api::legacy.legacy': unknown");
      expect(output).not.toContain('legacy.js');
    });

    test('also reads it from an extended tsconfig', async () => {
      const { root, strapi, generated } = await createApp();
      await outputFile(
        path.join(root, 'src', 'api', 'legacy', 'services', 'legacy.js'),
        'module.exports = () => ({ ping: () => "pong" });'
      );
      await outputFile(
        path.join(root, 'tsconfig.base.json'),
        JSON.stringify({ compilerOptions: { allowJs: true } })
      );
      await outputFile(
        path.join(root, 'tsconfig.json'),
        JSON.stringify({ extends: './tsconfig.base.json', include: ['src'] })
      );
      strapi.services = { 'api::legacy.legacy': {} };

      await generate({
        strapi,
        pwd: root,
        artifacts: { services: true },
        logger: { silent: true },
      });

      expect(await fs.readFile(generated('services.ts'), 'utf8')).toContain(
        "typeof import('../../src/api/legacy/services/legacy.js')"
      );
    });

    test.each([
      [
        'the tsconfig does not enable it',
        { 'tsconfig.json': JSON.stringify({ include: ['src'] }) },
      ],
      ['there is no tsconfig nor jsconfig', {}],
      ['the tsconfig cannot be parsed', { 'tsconfig.json': '{ "compilerOptions": ' }],
      [
        'the tsconfig has errors',
        {
          'tsconfig.json': JSON.stringify({
            compilerOptions: { allowJs: true, module: 'unknown' },
            include: ['src'],
          }),
        },
      ],
      [
        'the jsconfig disables it',
        { 'jsconfig.json': JSON.stringify({ compilerOptions: { allowJs: false } }) },
      ],
      ['the jsconfig cannot be parsed', { 'jsconfig.json': '{ "compilerOptions": ' }],
    ])('registers a JS source as unknown when %s', async (_, configs) => {
      const output = await generateWithConfigs(configs);

      expect(output).toContain("'api::legacy.legacy': unknown");
      expect(output).not.toContain('legacy.js');
    });
  });
});
