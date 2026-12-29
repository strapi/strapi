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
  type GenerateConfig = {
    onWarning?: (message: string) => void;
  };

  const reports = { contentTypes: { output: '', stats: {}, formatted: true } };

  const createTsUtils = ({
    warnings = [],
    failure,
  }: { warnings?: string[]; failure?: string } = {}) => ({
    generators: {
      generate: jest.fn(async ({ onWarning }: GenerateConfig) => {
        warnings.forEach((message) => onWarning?.(message));
        if (failure !== undefined) {
          throw new Error(failure);
        }
        return reports;
      }),
    },
  });

  const licenseWarning =
    'The license Strapi booted with includes license features that config.typescript.licensedFeatures does not list: sso. ...';
  const programWarning = 'typescript.strictTypes is on, but tsconfig.json leaves out ...';

  test('generates silently and returns the reports and every warning for the caller to log', async () => {
    const strapi = strapiWithConfig(true);
    const tsUtils = createTsUtils({ warnings: [licenseWarning, programWarning] });

    const result = await generateTypesSilently({ strapi, cwd: '/app', tsUtils });

    expect(tsUtils.generators.generate).toHaveBeenCalledWith({
      strapi,
      pwd: '/app',
      rootDir: undefined,
      logger: { silent: true, debug: false },
      artifacts: getTypeArtifacts(strapi),
      onWarning: expect.any(Function),
    });
    expect(result).toEqual({ reports, warnings: [licenseWarning, programWarning] });
  });

  test('returns no warning when there is nothing to report', async () => {
    const result = await generateTypesSilently({
      strapi: strapiWithConfig(true),
      cwd: '/app',
      tsUtils: createTsUtils(),
    });

    expect(result).toEqual({ reports, warnings: [] });
  });

  test('rejects with the reason a strict type generation failed, and that strict types are not active', async () => {
    const result = generateTypesSilently({
      strapi: strapiWithConfig(true),
      cwd: '/app',
      tsUtils: createTsUtils({ failure: 'Failed to generate types for services: boom' }),
    });

    await expect(result).rejects.toThrow(
      'Strict type generation failed: Failed to generate types for services: boom. ' +
        'Strict types are not active: the strict files under types/generated were not written, ' +
        'or are left from an earlier generation. Run `strapi ts:generate-types --debug` for details.'
    );
  });

  // Strict types off keeps the behaviour of a generation without them: no warning is returned, and
  // a failure rejects with the error of `generate`
  test('returns no warning with strict types off', async () => {
    const result = await generateTypesSilently({
      strapi: strapiWithConfig(undefined),
      cwd: '/app',
      tsUtils: createTsUtils({
        warnings: ['Several source files resolve to api::a.a, ignoring a.js'],
      }),
    });

    expect(result).toEqual({ reports, warnings: [] });
  });

  test('rejects with the error of the generation with strict types off', async () => {
    const result = generateTypesSilently({
      strapi: strapiWithConfig(undefined),
      cwd: '/app',
      tsUtils: createTsUtils({ failure: 'Failed to generate types for contentTypes: boom' }),
    });

    await expect(result).rejects.toThrow(/^Failed to generate types for contentTypes: boom$/);
  });
});
