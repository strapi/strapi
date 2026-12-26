import cluster from 'node:cluster';
import type { DevelopOptions } from '../develop';

jest.mock('node:cluster', () => ({
  __esModule: true,
  default: { isPrimary: false, isWorker: true, on: jest.fn(), fork: jest.fn() },
}));

const mockCluster = cluster as unknown as {
  isPrimary: boolean;
  isWorker: boolean;
  on: jest.Mock;
  fork: jest.Mock;
};

jest.mock('../core/ensure-admin-dependencies', () => ({
  handleAdminDependencies: jest.fn().mockResolvedValue(true),
}));

const mockCompile = jest.fn();
const mockCompilerCompile = jest.fn();
const mockCreateCompiler = jest.fn(() => ({ compile: mockCompilerCompile }));

jest.mock('@strapi/typescript-utils', () => ({
  compile: (...args: unknown[]) => mockCompile(...args),
  createCompiler: () => mockCreateCompiler(),
  generators: { generate: jest.fn().mockResolvedValue({}) },
}));

jest.mock('@strapi/utils', () => ({
  strings: { joinBy: (sep: string, ...parts: string[]) => parts.join(sep) },
}));

jest.mock('chokidar', () => {
  const watcher = { on: jest.fn(), close: jest.fn().mockResolvedValue(undefined) };
  watcher.on.mockReturnValue(watcher);
  return { watch: () => watcher };
});

const createStrapiInstance = () => {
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
    config: { get: jest.fn((_key: string, defaultValue?: unknown) => defaultValue) },
    log: { info: jest.fn() },
  };
  instance.load.mockResolvedValue(instance);
  return instance;
};

let strapiInstance = createStrapiInstance();

jest.mock('@strapi/core', () => ({
  createStrapi: () => strapiInstance,
}));

// eslint-disable-next-line import/first
import { develop } from '../develop';

const COMPILE_IN_PRIMARY_ENV = 'STRAPI_DEVELOP_COMPILE_IN_PRIMARY';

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

describe('develop compiles TypeScript in the primary', () => {
  let messageListenersBefore: ReturnType<typeof process.listeners>;
  let disconnectListenersBefore: ReturnType<typeof process.listeners>;

  beforeEach(() => {
    strapiInstance = createStrapiInstance();
    mockCompile.mockReset();
    mockCompilerCompile.mockReset();
    mockCompilerCompile.mockResolvedValue(undefined);
    mockCreateCompiler.mockClear();
    mockCluster.on.mockClear();
    mockCluster.fork.mockClear();
    messageListenersBefore = process.listeners('message');
    disconnectListenersBefore = process.listeners('disconnect');
  });

  afterEach(() => {
    mockCluster.isPrimary = false;
    mockCluster.isWorker = true;
    delete process.env[COMPILE_IN_PRIMARY_ENV];
    process
      .listeners('message')
      .filter((listener) => messageListenersBefore.includes(listener) === false)
      .forEach((listener) => process.removeListener('message', listener as () => void));
    process
      .listeners('disconnect')
      .filter((listener) => disconnectListenersBefore.includes(listener) === false)
      .forEach((listener) => process.removeListener('disconnect', listener as () => void));
  });

  describe('primary', () => {
    beforeEach(() => {
      mockCluster.isPrimary = true;
      mockCluster.isWorker = false;
    });

    const getMessageHandler = () => {
      const [, onMessage] = mockCluster.on.mock.calls.find(([event]) => event === 'message')!;
      return onMessage as (worker: { send: jest.Mock }, message: unknown) => Promise<void>;
    };

    test('uses one compiler for the session and tells the workers to compile through it', async () => {
      await runDevelop();
      const onMessage = getMessageHandler();
      const worker = { send: jest.fn() };

      await onMessage(worker, 'reload');
      await onMessage(worker, 'killed');

      expect(mockCreateCompiler).toHaveBeenCalledTimes(1);
      expect(mockCompile).not.toHaveBeenCalled();
      expect(mockCompilerCompile).toHaveBeenCalledTimes(2);
      expect(mockCompilerCompile).toHaveBeenCalledWith('/app', {
        configOptions: { ignoreDiagnostics: true },
      });
      expect(mockCluster.fork).toHaveBeenCalledTimes(2);
      expect(mockCluster.fork).toHaveBeenCalledWith({ [COMPILE_IN_PRIMARY_ENV]: 'true' });
    });

    test('compiles with diagnostics when a worker asks, and replies', async () => {
      await runDevelop();
      const worker = { send: jest.fn() };

      await getMessageHandler()(worker, { type: 'compile-ts' });

      expect(mockCompilerCompile).toHaveBeenLastCalledWith('/app', {
        configOptions: { ignoreDiagnostics: false },
      });
      expect(worker.send).toHaveBeenCalledWith({ type: 'compile-ts-result', error: undefined });
    });

    test('replies with the error when the compile a worker asked for fails', async () => {
      await runDevelop();
      mockCompilerCompile.mockRejectedValueOnce(new Error('TypeScript compilation failed'));
      const worker = { send: jest.fn() };

      await getMessageHandler()(worker, { type: 'compile-ts' });

      expect(worker.send).toHaveBeenCalledWith({
        type: 'compile-ts-result',
        error: 'TypeScript compilation failed',
      });
    });
  });

  describe('worker', () => {
    const answerCompileRequests = (error?: string) =>
      jest.fn((message: unknown) => {
        if ((message as { type?: string }).type === 'compile-ts') {
          process.nextTick(() =>
            process.emit('message', { type: 'compile-ts-result', error }, undefined)
          );
        }
        return true;
      });

    test('asks the primary to compile and starts the app', async () => {
      process.env[COMPILE_IN_PRIMARY_ENV] = 'true';
      const send = answerCompileRequests();
      const originalSend = process.send;
      process.send = send;

      try {
        await runDevelop();
      } finally {
        process.send = originalSend;
      }

      expect(send).toHaveBeenCalledWith({ type: 'compile-ts' });
      expect(mockCompile).not.toHaveBeenCalled();
      expect(strapiInstance.start).toHaveBeenCalledTimes(1);
    });

    test('stops the app when the compile in the primary fails', async () => {
      process.env[COMPILE_IN_PRIMARY_ENV] = 'true';
      const originalSend = process.send;
      process.send = answerCompileRequests('TypeScript compilation failed');

      let logger: ReturnType<typeof createLogger>;
      try {
        logger = await runDevelop();
      } finally {
        process.send = originalSend;
      }

      expect(strapiInstance.start).not.toHaveBeenCalled();
      expect(strapiInstance.destroy).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        'Error during development: TypeScript compilation failed'
      );
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Strapi is stopped'));
    });
  });
});
