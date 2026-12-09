import { execFileSync } from 'node:child_process';
import * as ts from 'typescript';

import { generateStrictDefinitions } from '../../../generators/strict';
import { createLogger, format } from '../../../generators/utils';

// prettier is ESM-only, and jest cannot run the dynamic import `format` loads it with. The tests
// below that need the real formatter run it in a child process (`prettierFormat`).
jest.mock('../../../generators/utils', () => ({
  ...jest.requireActual('../../../generators/utils'),
  format: jest.fn(async (content: string) => content),
}));

const mockFormat = jest.mocked(format);

/**
 * Formats `content` with the Prettier the generators use, in a child process, with the default
 * config of `format` (no Prettier config in the project)
 */
const prettierFormat = (content: string) =>
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { format } from 'prettier';
process.stdout.write(
  await format(process.argv[1], { parser: 'typescript', singleQuote: true, useTabs: false, tabWidth: 2 })
);`,
      content,
    ],
    { cwd: __dirname, encoding: 'utf8' }
  );

/**
 * The license that verified at boot, as `strapi.ee` exposes it: `undefined` boots without a license
 * (CE), an array of feature names boots with a license listing them.
 */
type BootLicense = string[] | undefined;

// A Strapi instance whose `typescript` config holds `typescript`, booted with `license`.
const strapiWith = (
  typescript: Record<string, unknown> = {},
  license: BootLicense = undefined
) => ({
  config: {
    get(path: string, fallback?: unknown) {
      const [namespace, key] = path.split('.');
      return namespace === 'typescript' && key !== undefined && Object.hasOwn(typescript, key)
        ? typescript[key]
        : fallback;
    },
  },
  ee: {
    isEE: license !== undefined,
    features: {
      list: () => (license ?? []).map((name) => ({ name })),
    },
  },
});

const silentLogger = () => createLogger({ silent: true });

const generate = (strapi: ReturnType<typeof strapiWith>) =>
  generateStrictDefinitions({ strapi, logger: silentLogger() });

describe('generateStrictDefinitions', () => {
  beforeEach(() => {
    mockFormat.mockReset();
    mockFormat.mockImplementation(async (content: string) => content);
  });

  test('emits the type-only opt-in to strict server contracts through @strapi/strapi', async () => {
    const { output } = await generate(strapiWith());

    expect(output).toContain("import type {} from '@strapi/strapi/strict-types';");
    // must not reach into @strapi/types or a plugin directly: the app does not depend on them
    expect(output).not.toContain('@strapi/types');
    expect(output).not.toContain('strapi-server');
  });

  test('declares the license scope with no licensed feature when `licensedFeatures` is unset', async () => {
    const { output } = await generate(strapiWith());

    expect(output).toContain(
      [
        '      interface Settings {',
        "        licenses: 'declared';",
        '      }',
        '',
        '      interface LicensedFeatures {}',
      ].join('\n')
    );
  });

  test('lists each licensed feature once, in config order', async () => {
    const { output } = await generate(
      strapiWith({ licensedFeatures: ['review-workflows', 'licensed', 'review-workflows'] })
    );

    expect(output).toContain(
      [
        '      interface LicensedFeatures {',
        '        "review-workflows": true;',
        '        "licensed": true;',
        '      }',
      ].join('\n')
    );
    expect(output.match(/"review-workflows"/g)).toHaveLength(1);
  });

  test.each([
    ['no feature', undefined],
    ['features', ['sso', 'licensed']],
  ])('emits valid TypeScript with %s', async (_, licensedFeatures) => {
    const { output } = await generate(
      strapiWith(licensedFeatures === undefined ? {} : { licensedFeatures })
    );

    const { diagnostics } = ts.transpileModule(output, {
      fileName: 'strict.ts',
      reportDiagnostics: true,
    });
    expect(diagnostics).toEqual([]);
  });

  test.each([
    ['a single name', 'review-workflows'],
    ['null', null],
    ['a name that is not a string', ['sso', 1]],
  ])('rejects %s', async (_, licensedFeatures) => {
    await expect(generate(strapiWith({ licensedFeatures }))).rejects.toThrow(
      'Invalid config.typescript.licensedFeatures value'
    );
  });

  describe('compares `licensedFeatures` with the license that verified at boot', () => {
    const warningsOf = async (licensedFeatures: string[] | undefined, license: BootLicense) => {
      const logger = silentLogger();
      const warn = jest.spyOn(logger, 'warn');
      const typescript = licensedFeatures === undefined ? {} : { licensedFeatures };

      const { output } = await generateStrictDefinitions({
        strapi: strapiWith(typescript, license),
        logger,
      });

      return { warnings: warn.mock.calls.map((args) => args.join(' ')), output };
    };

    test.each([
      ['CE, nothing listed', undefined, undefined],
      ['the license features, listed', ['sso', 'audit-logs'], ['audit-logs', 'sso']],
      ['a license with no feature, `licensed` listed', ['licensed'], []],
    ])('does not warn with %s', async (_, licensedFeatures, license) => {
      const { warnings } = await warningsOf(licensedFeatures, license);

      expect(warnings).toEqual([]);
    });

    test('warns once with the license features the config does not list', async () => {
      const { warnings } = await warningsOf(['sso'], ['sso', 'audit-logs', 'review-workflows']);

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('typescript.licensedFeatures');
      expect(warnings[0]).toContain('audit-logs, review-workflows');
      expect(warnings[0]).not.toContain('sso');
    });

    test('warns that `licensed` is not listed when a license with no feature verified', async () => {
      const { warnings } = await warningsOf(undefined, []);

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('does not list: licensed.');
    });

    test('warns once with the listed features the license does not include', async () => {
      const { warnings } = await warningsOf(['sso', 'audit-logs', 'licensed'], ['sso']);

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('typescript.licensedFeatures');
      expect(warnings[0]).toContain('audit-logs');
      expect(warnings[0]).not.toContain('sso');
    });

    test('warns that every listed feature is missing in CE', async () => {
      const { warnings } = await warningsOf(['review-workflows', 'licensed'], undefined);

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('review-workflows, licensed');
    });

    test('warns in both directions at once', async () => {
      const { warnings } = await warningsOf(['sso'], ['audit-logs']);

      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toContain('audit-logs');
      expect(warnings[1]).toContain('sso');
    });

    test('writes the license scope from the config, whatever the license', async () => {
      const fromConfig = await warningsOf(['sso'], undefined);
      const withLicense = await warningsOf(['sso'], ['audit-logs', 'review-workflows']);

      expect(withLicense.output).toBe(fromConfig.output);
    });
  });

  describe('formats the file with the project Prettier config, as the other generators do', () => {
    test('returns the formatted file', async () => {
      const strapi = strapiWith({ licensedFeatures: ['sso'] });
      const { output: unformatted } = await generate(strapi);
      mockFormat.mockImplementation(async (content: string) => `// formatted\n${content}`);

      const { output } = await generate(strapi);

      expect(mockFormat).toHaveBeenLastCalledWith(unformatted);
      expect(output).toBe(`// formatted\n${unformatted}`);
    });

    test('writes the file unformatted, with one warning, when formatting throws', async () => {
      mockFormat.mockRejectedValue(new Error('plugin failed'));
      const logger = silentLogger();
      const warn = jest.spyOn(logger, 'warn');

      const { output } = await generateStrictDefinitions({
        strapi: strapiWith({ licensedFeatures: ['sso'] }, ['sso']),
        logger,
        appDir: '/app',
        pwd: '/app/types/generated',
      });

      expect(output).toContain("import type {} from '@strapi/strapi/strict-types';");
      expect(output).toContain('"sso": true;');
      expect(warn.mock.calls.map((args) => args.join(' '))).toEqual([
        "Could not format types/generated/strict.d.ts, it is written unformatted: plugin failed. Check the plugins of the project's Prettier config.",
      ]);
    });

    // The output Prettier receives, formatted by the real Prettier with the default config
    const formattedWith = async (licensedFeatures: string[] | undefined) => {
      const { output } = await generate(
        strapiWith(licensedFeatures === undefined ? {} : { licensedFeatures })
      );

      return { output, formatted: prettierFormat(output) };
    };

    test('formats licensed features as the default config prints them', async () => {
      const { formatted } = await formattedWith(['sso', 'review-workflows']);

      expect(formatted).toContain(
        [
          '      interface LicensedFeatures {',
          '        sso: true;',
          "        'review-workflows': true;",
          '      }',
        ].join('\n')
      );
    });

    // A generation without licensed features was already formatted for the default config
    test('leaves the file unchanged without licensed features and the default config', async () => {
      const { output, formatted } = await formattedWith(undefined);

      expect(formatted).toBe(output);
    });
  });
});
