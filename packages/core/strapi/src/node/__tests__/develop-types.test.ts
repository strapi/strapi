import type { DevelopOptions } from '../develop';

const mockGenerate = jest.fn();

jest.mock('node:cluster', () => ({
  __esModule: true,
  default: { isPrimary: false, isWorker: true, on: jest.fn(), fork: jest.fn() },
}));

jest.mock('../core/ensure-admin-dependencies', () => ({
  handleAdminDependencies: jest.fn(),
}));

jest.mock('@strapi/typescript-utils', () => ({
  compile: jest.fn().mockResolvedValue(undefined),
  generators: {
    generate: (...args: unknown[]) => mockGenerate(...args),
  },
}));

jest.mock('@strapi/utils', () => ({
  strings: { joinBy: (sep: string, ...parts: string[]) => parts.join(sep) },
}));

jest.mock('chokidar', () => {
  const watcher = { on: jest.fn(), close: jest.fn().mockResolvedValue(undefined) };
  watcher.on.mockReturnValue(watcher);
  return { watch: () => watcher };
});

const createStrapiInstance = (strictTypes: boolean) => {
  const instance = {
    load: jest.fn(),
    start: jest.fn(),
    destroy: jest.fn().mockResolvedValue(undefined),
    reload: Object.assign(jest.fn(), {
      isWatching: true,
      isReloading: false,
      onResumeWatching: jest.fn(),
    }),
    dirs: { static: { public: '/app/public' } },
    config: {
      get: jest.fn((key: string, defaultValue?: unknown) =>
        key === 'typescript.strictTypes' ? strictTypes : defaultValue
      ),
    },
    log: { info: jest.fn() },
  };
  instance.load.mockResolvedValue(instance);
  return instance;
};

let strapiInstance = createStrapiInstance(true);

jest.mock('@strapi/core', () => ({
  createStrapi: () => strapiInstance,
}));

// eslint-disable-next-line import/first
import { develop } from '../develop';

const createLogger = () => {
  const spinner = {
    isSpinning: false,
    text: '',
    start() {
      return spinner;
    },
    succeed: jest.fn(),
    fail: jest.fn(),
  };
  return {
    warnings: 0,
    errors: 0,
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    log: jest.fn(),
    spinner: () => spinner,
  };
};

const runDevelop = async () => {
  const logger = createLogger();

  await develop({
    cwd: '/app',
    logger,
    tsconfig: { config: { options: { outDir: '/app/does-not-exist/dist' } }, path: '/app' },
    watchAdmin: false,
    buildAdmin: false,
  } as unknown as DevelopOptions);

  return logger;
};

describe('develop type generation', () => {
  let messageListenersBefore: ReturnType<typeof process.listeners>;

  beforeEach(() => {
    mockGenerate.mockReset();
    messageListenersBefore = process.listeners('message');
  });

  afterEach(() => {
    process
      .listeners('message')
      .filter((listener) => messageListenersBefore.includes(listener) === false)
      .forEach((listener) => process.removeListener('message', listener as () => void));
  });

  // `generate` logs the failure, silently here, then rejects
  const failGeneration = (reason: string) => {
    mockGenerate.mockRejectedValue(new Error(reason));
  };

  test('reports a failed strict type generation at error level', async () => {
    strapiInstance = createStrapiInstance(true);
    failGeneration('Failed to generate types for services: boom');

    const logger = await runDevelop();

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringMatching(
        /^Strict type generation failed: Failed to generate types for services: boom\. Strict types are not active/
      )
    );
    expect(logger.spinner().fail).toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    // A failed generation does not stop the server
    expect(strapiInstance.start).toHaveBeenCalledTimes(1);
  });

  const warnDuringGeneration = (...messages: string[]) => {
    mockGenerate.mockImplementation(
      async ({ onWarning }: { onWarning: (message: string) => void }) => {
        messages.forEach((message) => onWarning(message));
        return {};
      }
    );
  };

  const licenseWarning =
    'The license Strapi booted with includes license features that config.typescript.licensedFeatures does not list: sso. ...';

  test('prints each warning of the strict type generation once, at warn level', async () => {
    strapiInstance = createStrapiInstance(true);
    warnDuringGeneration(licenseWarning, 'typescript.strictTypes is on, but ...');

    const logger = await runDevelop();

    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls).toEqual([
      [licenseWarning],
      ['typescript.strictTypes is on, but ...'],
    ]);
  });

  test('reports a failed generation without the strict types text with strict types off', async () => {
    strapiInstance = createStrapiInstance(false);
    failGeneration('Failed to generate types for contentTypes: boom');

    const logger = await runDevelop();

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith('Failed to generate types for contentTypes: boom');
    expect(logger.spinner().fail).toHaveBeenCalled();
    expect(strapiInstance.start).toHaveBeenCalledTimes(1);
  });

  test('does not print generation warnings with strict types off', async () => {
    strapiInstance = createStrapiInstance(false);
    warnDuringGeneration('Several source files resolve to api::a.a, ignoring a.js');

    const logger = await runDevelop();

    expect(logger.warn).not.toHaveBeenCalled();
  });
});
