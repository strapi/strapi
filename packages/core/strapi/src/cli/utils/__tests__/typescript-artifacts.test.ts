import {
  generateTypesSilently,
  getTypeArtifacts,
  isStrictTypesEnabled,
} from '../typescript-artifacts';

const strapiWithConfig = (strictTypes: unknown) =>
  ({ config: { get: jest.fn(() => strictTypes) } }) as any;

describe('typescript.strictTypes', () => {
  test('is off when unset', () => {
    expect(isStrictTypesEnabled(strapiWithConfig(undefined))).toBe(false);
  });

  test.each([true, false])('accepts %s', (value) => {
    expect(isStrictTypesEnabled(strapiWithConfig(value))).toBe(value);
  });

  test.each(['true', 1, null, {}])('rejects %p', (value) => {
    expect(() => isStrictTypesEnabled(strapiWithConfig(value))).toThrow(
      /Invalid config\.typescript\.strictTypes value/
    );
  });

  test('generates only content-types and components when disabled', () => {
    expect(getTypeArtifacts(strapiWithConfig(undefined))).toEqual({
      contentTypes: true,
      components: true,
      plugins: false,
      services: false,
      controllers: false,
      policies: false,
      middlewares: false,
      strict: false,
    });
  });

  test('adds the strict artifacts when enabled', () => {
    expect(getTypeArtifacts(strapiWithConfig(true))).toEqual({
      contentTypes: true,
      components: true,
      plugins: true,
      services: true,
      controllers: true,
      policies: true,
      middlewares: true,
      strict: true,
    });
  });
});

describe('generateTypesSilently', () => {
  const createTsUtils = (warning: string | undefined, failure?: string) => ({
    generators: {
      generate: jest.fn(async ({ onFailure }: { onFailure?: (reason: string) => void }) => {
        if (failure !== undefined) {
          onFailure?.(failure);
        }
        return {};
      }),
      getStrictProgramWarning: jest.fn(() => warning),
    },
  });

  test('generates silently and returns the strict program warning for the caller to log', async () => {
    const strapi = strapiWithConfig(true);
    const tsUtils = createTsUtils('typescript.strictTypes is on, but tsconfig.json leaves out ...');

    const result = await generateTypesSilently({ strapi, cwd: '/app', tsUtils });

    expect(tsUtils.generators.generate).toHaveBeenCalledWith({
      strapi,
      pwd: '/app',
      rootDir: undefined,
      logger: { silent: true, debug: false },
      artifacts: getTypeArtifacts(strapi),
      onFailure: expect.any(Function),
    });
    expect(tsUtils.generators.getStrictProgramWarning).toHaveBeenCalledWith({
      pwd: '/app',
      rootDir: undefined,
      artifacts: getTypeArtifacts(strapi),
    });
    expect(result).toEqual({
      error: undefined,
      warning: 'typescript.strictTypes is on, but tsconfig.json leaves out ...',
    });
  });

  test('returns neither when there is nothing to report', async () => {
    const result = await generateTypesSilently({
      strapi: strapiWithConfig(undefined),
      cwd: '/app',
      tsUtils: createTsUtils(undefined),
    });

    expect(result).toEqual({ error: undefined, warning: undefined });
  });

  test('returns the reason a strict type generation failed, and that strict types are not active', async () => {
    const result = await generateTypesSilently({
      strapi: strapiWithConfig(true),
      cwd: '/app',
      tsUtils: createTsUtils(undefined, 'Failed to generate types for services: boom'),
    });

    expect(result.error).toBe(
      'Strict type generation failed: Failed to generate types for services: boom. ' +
        'Strict types are not active: the strict files under types/generated were not written, ' +
        'or are left from an earlier generation. Run `strapi ts:generate-types --debug` for details.'
    );
  });

  // Strict types off keeps the behaviour of a generation without them: a failure is not reported
  test('does not report a failure with strict types off', async () => {
    const result = await generateTypesSilently({
      strapi: strapiWithConfig(undefined),
      cwd: '/app',
      tsUtils: createTsUtils(undefined, 'Failed to generate types for contentTypes: boom'),
    });

    expect(result.error).toBeUndefined();
  });

  test('checks the program only after the generation', async () => {
    const calls: string[] = [];
    const tsUtils = {
      generators: {
        generate: jest.fn(async () => {
          calls.push('generate');
          return {};
        }),
        getStrictProgramWarning: jest.fn(() => {
          calls.push('getStrictProgramWarning');
          return undefined;
        }),
      },
    };

    await generateTypesSilently({ strapi: strapiWithConfig(true), cwd: '/app', tsUtils });

    expect(calls).toEqual(['generate', 'getStrictProgramWarning']);
  });
});
