import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';

import { databaseFromEnv, type Database } from '../db/database';
import { assertEdition, editionFromEnv, getInstanceFeatures, type Edition } from '../edition';
import { HOST, PROBE_TIMEOUT, strapiBin } from './config';
import { adminIndexFile, hasAdminBuild } from './build';
import { appEnv } from './env';
import type { App } from './generate';

/**
 * How the server runs. Only `develop` for now; a `prod` mode (`strapi start` on a production
 * build) can be added per Playwright project later.
 */
export type ServerMode = 'develop';

export interface StartServerOptions {
  port: number;
  mode?: ServerMode;
  /** Fail before starting when the admin build is missing. Set it for UI tests. */
  requireAdmin?: boolean;
  /**
   * Default: the database of the run (`databaseFromEnv()`, from `TESTS_DATABASE`). Call
   * resetDatabase() first for an empty database.
   */
  database?: Database;
  env?: NodeJS.ProcessEnv;
  /** Default: the run's edition (`STRAPI_TEST_EDITION`, see edition/index.ts). */
  edition?: Edition;
  /**
   * Load the test plugin (tests-next/shared/test-plugin). Default: true. Without it, the server
   * can't check that Strapi booted in the expected edition.
   */
  testPlugin?: boolean;
  /** Register the fake AI translations provider. Needs EE with the `cms-byok-ai` feature. */
  fakeAiProvider?: boolean;
  /** Max time to wait for the server to be ready. Default: 120 s. */
  timeout?: number;
}

export interface Server {
  app: App;
  database: Database;
  edition: Edition;
  port: number;
  url: string;
  /** The process group leader. A restart() changes it. */
  readonly pid: number;
  /**
   * Everything the server printed so far, or only what it printed after `since`, a `logMark()`
   * value. Only the last 200 KB are kept: what came before is gone.
   */
  logs: (since?: number) => string;
  /** How much the server printed so far: pass it to `logs()` later to get what came after. */
  logMark: () => number;
  stop: () => Promise<void>;
  /**
   * Stop the server, run `beforeStart` while it is down, then start it again on the same port
   * with the same options, and wait for the same readiness as startServer(). The `Server` object
   * stays the same (its `pid` changes), so whoever holds it keeps using it, and `logs()` goes on
   * after the restart. See restoreApp() for the restore the ui suite runs after a schema change.
   */
  restart: (options?: RestartOptions) => Promise<void>;
}

export interface RestartOptions {
  /** Runs once the server is down, before it starts again: restore files, the database file. */
  beforeStart?: () => void | Promise<void>;
}

const MAX_LOG_LENGTH = 200_000;

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const isPortFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, HOST);
  });

const isHealthy = async (url: string) => {
  try {
    const res = await fetch(`${url}/_health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT) });
    return res.status === 204;
  } catch {
    return false;
  }
};

/** The develop worker can outlive the group leader for a moment. */
const waitForPortFree = async (port: number) => {
  for (let i = 0; i < 100 && !(await isPortFree(port)); i += 1) {
    await sleep(50);
  }
};

const hasExited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

const exited = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (hasExited(child)) {
      resolve();
    } else {
      child.once('exit', () => resolve());
    }
  });

/** Signal the whole process group: `strapi develop` runs a primary and a worker process. */
const signalGroup = (child: ChildProcess, signal: NodeJS.Signals) => {
  if (child.pid === undefined) {
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    // already gone
  }
};

/**
 * Every server process group this runner started and that is still running. The groups are
 * detached, so a Ctrl-C in the terminal doesn't reach them: they are killed when the runner
 * process exits or is interrupted, even if a test or hook timed out before it could stop them.
 */
const liveServers = new Map<ChildProcess, number>();

const killAllServers = () => {
  for (const child of liveServers.keys()) {
    signalGroup(child, 'SIGKILL');
  }
  liveServers.clear();
};

let cleanupInstalled = false;
const installCleanup = () => {
  if (cleanupInstalled) {
    return;
  }
  cleanupInstalled = true;

  process.on('exit', killAllServers);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => {
      killAllServers();
      // Keep the default behaviour (exit) when nobody else handles the signal.
      if (process.listenerCount(signal) === 0) {
        process.kill(process.pid, signal);
      }
    });
  }
};

/** Stop every server this runner started. Use it in a final hook, after a possible timeout. */
export const stopAllServers = async () => {
  await Promise.all(
    [...liveServers].map(async ([child, port]) => {
      signalGroup(child, 'SIGINT');
      const timer = setTimeout(() => signalGroup(child, 'SIGKILL'), 10_000);
      await exited(child);
      clearTimeout(timer);
      await waitForPortFree(port);
    })
  );
};

/**
 * Start a test app with `strapi develop --no-watch-admin --no-build-admin`.
 *
 * Ready means `/_health` answers 204 while the process is still alive. If the process can't
 * start, exits first, or the timeout passes, it rejects with the cause and the server output.
 */
export const startServer = async (app: App, options: StartServerOptions): Promise<Server> => {
  const {
    port,
    mode = 'develop',
    requireAdmin = false,
    env,
    database = databaseFromEnv(),
    edition = editionFromEnv(),
    testPlugin = true,
    fakeAiProvider = false,
    timeout = 120_000,
  } = options;

  if (process.platform === 'win32') {
    // stop() signals the process group with a negative PID, which Windows doesn't support.
    throw new Error('The /tests-next suites do not run on Windows yet.');
  }
  if (fakeAiProvider && !testPlugin) {
    throw new Error('fakeAiProvider needs the test plugin: drop testPlugin: false.');
  }
  if (requireAdmin && !hasAdminBuild(app)) {
    // Without a build, `--no-build-admin` still passes the readiness check but /admin is a 404.
    throw new Error(`${adminIndexFile(app)} is missing: run buildAdmin() before startServer().`);
  }
  if (!(await isPortFree(port))) {
    throw new Error(
      `Port ${port} is already in use (another test app, or a stale Strapi process?).`
    );
  }

  installCleanup();

  const args = mode === 'develop' ? ['develop', '--no-watch-admin', '--no-build-admin'] : [];
  const url = `http://${HOST}:${port}`;

  // One log for the server's whole life: a restart appends to it.
  let output = '';
  // Characters printed since the start, `output` keeping the last ones: a mark stays valid after
  // the start of `output` is dropped.
  let printed = 0;
  const append = (chunk: Buffer) => {
    const text = chunk.toString();
    printed += text.length;
    output = (output + text).slice(-MAX_LOG_LENGTH);
  };

  const stopProcess = async (child: ChildProcess) => {
    if (child.pid === undefined || hasExited(child)) {
      return;
    }
    signalGroup(child, 'SIGINT');
    const timer = setTimeout(() => signalGroup(child, 'SIGKILL'), 10_000);
    await exited(child);
    clearTimeout(timer);

    await waitForPortFree(port);
  };

  /** Spawn the server and wait until it is ready, or fail with the cause and its output. */
  const launch = async (server: Server) => {
    // serve.cjs leads the group and kills it when this runner goes away (see the file).
    const child = spawn(
      process.execPath,
      [path.join(__dirname, 'serve.cjs'), strapiBin(), ...args],
      {
        cwd: app.dir,
        env: {
          ...appEnv(app, { database, edition, testPlugin, fakeAiProvider, env }),
          PORT: String(port),
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        // Own process group, so stop() reaches the develop primary and worker too.
        detached: true,
      }
    );

    let spawnError: Error | undefined;
    child.once('error', (error) => {
      spawnError = error;
    });
    if (child.pid !== undefined) {
      liveServers.set(child, port);
    }
    child.once('exit', () => liveServers.delete(child));

    // The runner must be able to exit while the server runs (for example after a hook timeout):
    // the exit handler above, or serve.cjs on disconnect, kills the group then.
    child.unref();
    child.channel?.unref();

    for (const stream of [child.stdout, child.stderr]) {
      stream!.on('data', append);
      (stream as unknown as net.Socket).unref();
    }

    const start = Date.now();

    while (!(await isHealthy(url))) {
      if (spawnError) {
        throw new Error(`Could not start Strapi (${app.name}): ${spawnError.message}`, {
          cause: spawnError,
        });
      }
      if (hasExited(child)) {
        throw new Error(`Strapi (${app.name}) exited before it was ready:\n${output.slice(-4000)}`);
      }
      if (Date.now() - start > timeout) {
        await stopProcess(child);
        throw new Error(
          `Strapi (${app.name}) was not ready after ${timeout} ms:\n${output.slice(-4000)}`
        );
      }
      await sleep(50);
    }

    // Strapi boots as CE, with a warning, when it rejects the license: fail the run instead.
    if (testPlugin) {
      try {
        assertEdition(await getInstanceFeatures(server), edition);
      } catch (error) {
        await stopProcess(child);
        // Strapi says why it switched to CE early in the boot: the output tail can miss it.
        const reasons = output.split('\n').filter((line) => line.includes('Switching to CE.'));
        throw new Error([(error as Error).message, ...reasons, output.slice(-4000)].join('\n'), {
          cause: error,
        });
      }
    }

    return child;
  };

  let current: ChildProcess | undefined;

  const server: Server = {
    app,
    database,
    edition,
    port,
    url,
    get pid() {
      return current!.pid!;
    },
    logs: (since = 0) => output.slice(Math.max(0, since - (printed - output.length))),
    logMark: () => printed,
    async stop() {
      if (current) {
        await stopProcess(current);
      }
    },
    async restart({ beforeStart } = {}) {
      await server.stop();
      await beforeStart?.();
      current = await launch(server);
    },
  };

  current = await launch(server);

  return server;
};

export const stopServer = (server: Server) => server.stop();
