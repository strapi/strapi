import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { DevelopOptions } from '../develop';

const mockWatch = jest.fn();

jest.mock('node:cluster', () => ({
  __esModule: true,
  default: { isPrimary: false, isWorker: true, on: jest.fn(), fork: jest.fn() },
}));

jest.mock('../core/ensure-admin-dependencies', () => ({
  handleAdminDependencies: jest.fn(),
}));

jest.mock('@strapi/typescript-utils', () => ({
  compile: jest.fn(),
  generators: { generate: jest.fn().mockResolvedValue({}) },
}));

jest.mock('@strapi/utils', () => ({
  strings: { joinBy: (sep: string, ...parts: string[]) => parts.join(sep) },
}));

jest.mock('chokidar', () => ({
  watch: (...args: unknown[]) => mockWatch(...args),
}));

/** The reloader of `@strapi/core`, without the skip that the `isWatching` setter queues. */
const createReload = () => {
  const listeners: Array<() => void> = [];
  const reload = Object.assign(jest.fn(), {
    isWatching: true,
    isReloading: false,
    resumeWatching() {
      reload.isWatching = true;
      listeners.forEach((listener) => listener());
    },
    onResumeWatching(listener: () => void) {
      listeners.push(listener);
    },
  });
  return reload;
};

const createStrapiInstance = () => {
  const instance = {
    load: jest.fn(),
    start: jest.fn(),
    destroy: jest.fn().mockResolvedValue(undefined),
    reload: createReload(),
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

const spinner = {
  isSpinning: false,
  text: '',
  start: () => spinner,
  succeed: jest.fn(),
  fail: jest.fn(),
};

const logger = {
  warnings: 0,
  errors: 0,
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  log: jest.fn(),
  spinner: () => spinner,
};

describe('develop file watcher', () => {
  let appDir: string;
  let messageListenersBefore: ReturnType<typeof process.listeners>;

  const file = (name: string) => path.join(appDir, name);

  // What chokidar lists: the folders it watches, with the names it saw in each
  let watched: Record<string, string[]>;

  /** Chokidar drops a deleted file at once. With fs.watch, it reports it up to 100 ms later. */
  const drop = (filePath: string) => {
    const dir = path.dirname(filePath);
    watched[dir] = watched[dir].filter((name) => name !== path.basename(filePath));
  };

  /** Sends a chokidar event to develop, and waits for develop to handle it. */
  const emit = async (event: 'add' | 'change' | 'unlink' | 'ready', filePath = '') => {
    if (event === 'add') {
      drop(filePath);
      watched[path.dirname(filePath)].push(path.basename(filePath));
    }
    if (event === 'unlink') {
      drop(filePath);
    }

    const watcher = mockWatch.mock.results[0].value;
    const calls: Array<[string, (file: string) => unknown]> = watcher.on.mock.calls;
    await Promise.all(
      calls.filter(([name]) => name === event).map(([, handler]) => handler(filePath))
    );
  };

  beforeEach(async () => {
    appDir = await fs.mkdtemp(path.join(os.tmpdir(), 'strapi-develop-watcher-'));
    await fs.mkdir(path.join(appDir, 'components'));
    await fs.writeFile(file('schema.json'), '{"loaded":true}');
    await fs.writeFile(file('components/part.json'), '{"loaded":true}');
    await fs.writeFile(file('export.tar.gz'), Buffer.alloc(1024 * 1024 + 1));

    strapiInstance = createStrapiInstance();
    mockWatch.mockReset();

    watched = {
      [path.dirname(appDir)]: [path.basename(appDir)],
      [appDir]: fsSync.readdirSync(appDir),
      [file('components')]: fsSync.readdirSync(file('components')),
    };
    const watcher = {
      on: jest.fn(),
      close: jest.fn().mockResolvedValue(undefined),
      getWatched: () =>
        Object.fromEntries(Object.entries(watched).map(([dir, names]) => [dir, [...names]])),
    };
    watcher.on.mockReturnValue(watcher);
    mockWatch.mockReturnValue(watcher);
    messageListenersBefore = process.listeners('message');

    await develop({
      cwd: appDir,
      logger,
      watchAdmin: false,
      buildAdmin: false,
    } as unknown as DevelopOptions);
    await emit('ready');
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    process
      .listeners('message')
      .filter((listener) => messageListenersBefore.includes(listener) === false)
      .forEach((listener) => process.removeListener('message', listener as () => void));
    await fs.rm(appDir, { recursive: true, force: true });
  });

  /** A refused save: watching goes off, files are written and rolled back, watching resumes. */
  const refusedSave = async (rollback: () => Promise<void>) => {
    strapiInstance.reload.isWatching = false;
    await rollback();
    strapiInstance.reload.resumeWatching();
  };

  test('restarts on a file change', async () => {
    await fs.writeFile(file('schema.json'), '{"changed":true}');
    await emit('change', file('schema.json'));

    expect(strapiInstance.reload).toHaveBeenCalledTimes(1);
  });

  test('does not restart while watching is off', async () => {
    strapiInstance.reload.isWatching = false;
    await fs.writeFile(file('schema.json'), '{"changed":true}');
    await emit('change', file('schema.json'));

    expect(strapiInstance.reload).not.toHaveBeenCalled();
  });

  test('does not restart for the writes of a refused save that arrive after watching resumed', async () => {
    await refusedSave(async () => {
      await fs.writeFile(file('schema.json'), '{"refused":true}');
      await fs.writeFile(file('components/part.json'), '{"refused":true}');
      await fs.writeFile(file('created.json'), '{"refused":true}');
      await fs.writeFile(file('schema.json'), '{"loaded":true}');
      await fs.writeFile(file('components/part.json'), '{"loaded":true}');
      await fs.rm(file('created.json'));
    });

    await emit('change', file('schema.json'));
    await emit('change', file('components/part.json'));
    await emit('add', file('created.json'));
    await emit('unlink', file('created.json'));

    expect(strapiInstance.reload).not.toHaveBeenCalled();
  });

  test.each([
    ['changed', 'change', () => fs.writeFile(file('schema.json'), '{"changed":true}')],
    ['deleted', 'unlink', () => fs.rm(file('schema.json'))],
  ] as const)('restarts when a file is %s after watching resumed', async (_, event, change) => {
    await refusedSave(async () => {
      await fs.writeFile(file('schema.json'), '{"refused":true}');
      await fs.writeFile(file('schema.json'), '{"loaded":true}');
    });

    await emit('change', file('schema.json'));
    expect(strapiInstance.reload).not.toHaveBeenCalled();

    await change();
    await emit(event, file('schema.json'));

    expect(strapiInstance.reload).toHaveBeenCalledTimes(1);
  });

  test('restarts when a file is created after watching resumed', async () => {
    await refusedSave(async () => {});

    await fs.writeFile(file('created.json'), '{}');
    await emit('add', file('created.json'));

    expect(strapiInstance.reload).toHaveBeenCalledTimes(1);
  });

  test('does not restart for a restored file whose deletion chokidar reported while watching was off', async () => {
    await refusedSave(async () => {
      await fs.rm(file('components/part.json'));
      await emit('unlink', file('components/part.json'));
      await fs.writeFile(file('components/part.json'), '{"loaded":true}');
    });

    await emit('add', file('components/part.json'));
    await emit('change', file('components/part.json'));

    expect(strapiInstance.reload).not.toHaveBeenCalled();
  });

  test.each([
    ['a change', ['change']],
    ['a deletion and a creation', ['unlink', 'add']],
  ] as const)(
    'does not restart for a restored file that chokidar reports as %s after watching resumed',
    async (_, events) => {
      await refusedSave(async () => {
        await fs.rm(file('components/part.json'));
        drop(file('components/part.json'));
        await fs.writeFile(file('components/part.json'), '{"loaded":true}');
      });

      for (const event of events) {
        await emit(event, file('components/part.json'));
      }

      expect(strapiInstance.reload).not.toHaveBeenCalled();
    }
  );

  test('restarts when a restored file changes after watching resumed', async () => {
    await refusedSave(async () => {
      await fs.rm(file('components/part.json'));
      await emit('unlink', file('components/part.json'));
      await fs.writeFile(file('components/part.json'), '{"loaded":true}');
    });

    await emit('add', file('components/part.json'));
    expect(strapiInstance.reload).not.toHaveBeenCalled();

    await fs.writeFile(file('components/part.json'), '{"changed":true}');
    await emit('change', file('components/part.json'));

    expect(strapiInstance.reload).toHaveBeenCalledTimes(1);
  });

  test('compares a file over 1 MiB by size and modification time, without reading it', async () => {
    const readFile = jest.spyOn(fs, 'readFile');

    await refusedSave(async () => {});
    await emit('change', file('export.tar.gz'));
    await emit('change', file('schema.json'));

    expect(strapiInstance.reload).not.toHaveBeenCalled();
    const readFiles = readFile.mock.calls.map(([readPath]) => readPath);
    expect(readFiles).toContain(file('schema.json'));
    expect(readFiles).not.toContain(file('export.tar.gz'));

    const later = new Date(Date.now() + 60_000);
    await fs.utimes(file('export.tar.gz'), later, later);
    await emit('change', file('export.tar.gz'));

    expect(strapiInstance.reload).toHaveBeenCalledTimes(1);
  });
});
