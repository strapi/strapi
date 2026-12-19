import cluster from 'node:cluster';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import type chokidarType from 'chokidar';
import type { createStrapi as CreateStrapi } from '@strapi/core';
import type { CLIContext } from '../cli/types';
import { cleanupDistDirectory } from './core/clean-dist';
import { handleAdminDependencies } from './core/ensure-admin-dependencies';
import { getTimer, prettyTime } from './core/timer';
import type { WebpackWatcher } from './webpack/watch';
import type { ViteWatcher } from './vite/watch';
import type { Logger } from '../cli/utils/logger';

// Lazy: worker-only deps; primary cluster process should not pay for them
const lazy = <T>(spec: string): (() => T) => {
  let cached: T | undefined;
  return (): T => {
    if (cached === undefined) {
      cached = require(spec);
    }
    return cached as T;
  };
};
const tsUtils = lazy<typeof import('@strapi/typescript-utils')>('@strapi/typescript-utils');
const utils = lazy<typeof import('@strapi/utils')>('@strapi/utils');
const chokidar = lazy<typeof chokidarType>('chokidar');
const core = lazy<typeof import('@strapi/core')>('@strapi/core');
const buildCtx = lazy<typeof import('./create-build-context')>('./create-build-context');
const staticFs = lazy<typeof import('./staticFiles')>('./staticFiles');

interface DevelopOptions extends CLIContext {
  /**
   * Which bundler to use for building.
   *
   * @default vite
   */
  bundler?: 'webpack' | 'vite';
  polling?: boolean;
  /**
   * Open the admin in a browser after the server listens. `true` opens it on the first start of
   * the session, `false` never opens it, `undefined` keeps the default (only when no admin user
   * exists and `admin.autoOpen` is not `false`).
   */
  open?: boolean;
  watchAdmin?: boolean;
  buildAdmin?: boolean;
  /**
   * Auto-install missing admin dependencies
   *
   * @default true
   */
  installDeps?: boolean;
}

// Set by the primary on workers it forks after a worker has started, so they know they are not the
// first start. A worker that failed before its server listened does not count.
const RESTART_ENV = 'STRAPI_DEVELOP_RESTART';

// Set by the primary on workers of a TypeScript project: the worker asks the primary to compile
// instead of compiling itself. The primary outlives the workers, so it keeps what it parsed
// (mostly the declaration files of the dependencies) from one compile to the next.
const COMPILE_IN_PRIMARY_ENV = 'STRAPI_DEVELOP_COMPILE_IN_PRIMARY';

type CompileRequest = { type: 'compile-ts' };
type CompileResult = { type: 'compile-ts-result'; error?: string };

const isCompileRequest = (message: unknown): message is CompileRequest =>
  (message as CompileRequest | undefined)?.type === 'compile-ts';

const isCompileResult = (message: unknown): message is CompileResult =>
  (message as CompileResult | undefined)?.type === 'compile-ts-result';

/**
 * Compiles in the primary, with diagnostics. Rejects with the error the compile threw there.
 */
const compileInPrimary = () =>
  new Promise<void>((resolve, reject) => {
    const onMessage = (message: unknown) => {
      if (!isCompileResult(message)) {
        return;
      }

      process.off('message', onMessage);

      if (message.error === undefined) {
        resolve();
      } else {
        reject(new Error(message.error));
      }
    };

    process.on('message', onMessage);
    process.send!({ type: 'compile-ts' } satisfies CompileRequest);
  });

/**
 * `--open` opens the admin once per `strapi develop` session: restarted workers fall back to the
 * default behaviour. `--no-open` applies to every start.
 */
const getWorkerOpenOption = (open: boolean | undefined, isRestart: boolean) =>
  isRestart && open === true ? undefined : open;

const develop = async ({
  cwd,
  polling,
  logger,
  tsconfig,
  watchAdmin,
  buildAdmin,
  installDeps = true,
  ...options
}: DevelopOptions) => {
  const timer = getTimer();

  if (cluster.isPrimary) {
    const shouldContinue = await handleAdminDependencies({
      cwd,
      logger,
      installIfMissing: installDeps,
    });

    if (!shouldContinue) {
      return;
    }

    // Kept for the whole session: a compile after the first one only parses the files that changed
    const compiler = tsconfig?.config ? tsUtils().createCompiler() : undefined;
    // Compiles one at a time: they all clean and write the same dist directory
    let lastCompile: Promise<void> = Promise.resolve();

    const compileTs = (ignoreDiagnostics: boolean) => {
      const run = async () => {
        await cleanupDistDirectory({
          appDir: cwd,
          distDir: tsconfig?.config?.options?.outDir,
          logger,
          timer,
        });
        await compiler!.compile(cwd, { configOptions: { ignoreDiagnostics } });
      };

      lastCompile = lastCompile.then(run, run);
      return lastCompile;
    };

    const fork = (env: Record<string, string> = {}) => {
      const workerEnv = compiler ? { ...env, [COMPILE_IN_PRIMARY_ENV]: 'true' } : env;

      if (Object.keys(workerEnv).length > 0) {
        cluster.fork(workerEnv);
      } else {
        cluster.fork();
      }
    };

    if (compiler) {
      // Build without diagnostics in case schemas have changed
      try {
        await compileTs(true);
      } catch (err: unknown) {
        logger.error(`Error during initial TypeScript compilation: ${(err as Error).message}`);
        // We don't return here because we want to attempt to start the server even if the initial compilation fails, as it can be fixed while the server is running
      }
    }

    /**
     * IF we're not watching the admin we're going to build it, this makes
     * sure that at least the admin is built for users & they can interact
     * with the application.
     */
    if (!watchAdmin && buildAdmin) {
      timer.start('createBuildContext');
      const contextSpinner = logger.spinner(`Building build context`).start();
      console.log('');

      const ctx = await buildCtx().createBuildContext({
        cwd,
        logger,
        tsconfig,
        options,
      });
      const contextDuration = timer.end('createBuildContext');
      contextSpinner.text = `Building build context (${prettyTime(contextDuration)})`;
      contextSpinner.succeed();

      timer.start('creatingAdmin');
      const adminSpinner = logger.spinner(`Creating admin`).start();

      await staticFs().writeStaticClientFiles(ctx);

      if (ctx.bundler === 'webpack') {
        const { build: buildWebpack } = await import('./webpack/build');
        await buildWebpack(ctx);
      } else if (ctx.bundler === 'vite') {
        const { build: buildVite } = await import('./vite/build');
        await buildVite(ctx);
      }

      const adminDuration = timer.end('creatingAdmin');
      adminSpinner.text = `Creating admin (${prettyTime(adminDuration)})`;
      adminSpinner.succeed();
    }

    // Only a worker whose server listened opened the admin, so only that makes the next worker a
    // restart. A worker that failed before start() leaves `--open` for the one that replaces it.
    let hasStarted = false;

    cluster.on('message', async (worker, message) => {
      if (isCompileRequest(message)) {
        let error: string | undefined;
        try {
          await compileTs(false);
        } catch (err: unknown) {
          error = err instanceof Error ? err.message : String(err);
        }
        worker.send({ type: 'compile-ts-result', error } satisfies CompileResult);
        return;
      }

      switch (message) {
        case 'started': {
          hasStarted = true;
          break;
        }
        case 'reload': {
          if (compiler) {
            try {
              // Build without diagnostics in case schemas have changed
              await compileTs(true);
            } catch (err: unknown) {
              const message = err instanceof Error ? err.message : String(err);
              logger.error(`Error during TypeScript compilation on reload: ${message}`);
              process.exit(1);
            }
          }
          logger.debug('cluster has the reload message, sending the worker kill message');
          worker.send('kill');
          break;
        }
        case 'killed': {
          logger.debug('cluster has the killed message, forking the cluster');
          if (hasStarted) {
            fork({ [RESTART_ENV]: 'true' });
          } else {
            fork();
          }
          break;
        }
        case 'stop': {
          process.exit(1);
          break;
        }
        default:
          break;
      }
    });

    fork();
  }

  if (cluster.isWorker) {
    timer.start('loadStrapi');
    const loadStrapiSpinner = logger.spinner(`Loading Strapi`).start();

    const strapi = core().createStrapi({
      appDir: cwd,
      distDir: tsconfig?.config.options.outDir ?? '',
      autoReload: true,
      serveAdminPanel: !watchAdmin,
      open: getWorkerOpenOption(options.open, process.env[RESTART_ENV] === 'true'),
    });

    /**
     * If we're watching the admin panel then we're going to attach the watcher
     * as a strapi middleware.
     */
    let bundleWatcher: WebpackWatcher | ViteWatcher | undefined;

    const strapiInstance = await strapi.load();

    const contextSpinner = logger.spinner(`Building build context`);
    const adminSpinner = logger.spinner(`Creating admin`);
    const generatingTsSpinner = logger.spinner(`Generating types`);
    const compilingTsSpinner = logger.spinner(`Compiling TS`);

    // Stops the app once: the failed-compile path and the restart path can both call it.
    // The flag is set only once destroy() resolves: a destroy() that throws leaves the app
    // half running (cron, server, database), so it does not count as stopped.
    let isStopped = false;
    const stopApp = async () => {
      if (isStopped === true) {
        return;
      }
      await strapiInstance.destroy();
      isStopped = true;
      // Not awaited: the restart does not wait for the admin bundler to close.
      bundleWatcher?.close().catch((closeError: unknown) => {
        const closeMessage = closeError instanceof Error ? closeError.message : String(closeError);
        logger.error(`Error while closing the admin bundler: ${closeMessage}`);
      });
    };

    let watcherStarted = false;
    const ensureWatcher = () => {
      if (!watcherStarted) {
        watcherStarted = true;
        startWatcher(strapiInstance, cwd, polling ?? false, logger, stopApp);
      }
    };

    try {
      if (watchAdmin) {
        timer.start('createBuildContext');
        contextSpinner.start();

        const ctx = await buildCtx().createBuildContext({
          cwd,
          logger,
          strapi,
          tsconfig,
          options,
          dev: true,
        });
        const contextDuration = timer.end('createBuildContext');
        contextSpinner.text = `Building build context (${prettyTime(contextDuration)})`;
        contextSpinner.succeed();

        timer.start('creatingAdmin');
        adminSpinner.start();

        await staticFs().writeStaticClientFiles(ctx);

        if (ctx.bundler === 'webpack') {
          const { watch: watchWebpack } = await import('./webpack/watch');
          bundleWatcher = await watchWebpack(ctx);
        } else if (ctx.bundler === 'vite') {
          const { watch: watchVite } = await import('./vite/watch');
          bundleWatcher = await watchVite(ctx);
        }

        const adminDuration = timer.end('creatingAdmin');
        adminSpinner.text = `Creating admin (${prettyTime(adminDuration)})`;
        adminSpinner.succeed();
      }

      const loadStrapiDuration = timer.end('loadStrapi');
      loadStrapiSpinner.text = `Loading Strapi (${prettyTime(loadStrapiDuration)})`;
      loadStrapiSpinner.succeed();

      // For TS projects, type generation is a requirement for the develop command so that the server can restart
      // For JS projects, we respect the experimental autogenerate setting
      if (tsconfig?.config || strapi.config.get('typescript.autogenerate') !== false) {
        timer.start('generatingTS');
        generatingTsSpinner.start();

        try {
          const reports = await tsUtils().generators.generate({
            strapi: strapiInstance,
            pwd: cwd,
            rootDir: undefined,
            logger: { silent: true, debug: false },
            artifacts: { contentTypes: true, components: true },
          });

          const generatingDuration = timer.end('generatingTS');
          generatingTsSpinner.text = `Generating types (${prettyTime(generatingDuration)})`;
          generatingTsSpinner.succeed();

          // The generators run silently, so their formatting warnings are summed up in one line.
          // Each artifact is saved as `<artifact>.d.ts`.
          const unformattedFiles = Object.keys(reports)
            .filter((artifact) => reports[artifact].formatted === false)
            .map((artifact) => `${artifact}.d.ts`);

          if (unformattedFiles.length > 0) {
            logger.warn(
              `Prettier could not format ${unformattedFiles.join(', ')}, so the types were written unformatted. Run "strapi ts:generate-types" to see the error.`
            );
          }
        } catch (err: unknown) {
          // A type generation failure is reported, and develop goes on to the next step.
          // The type files can be stale, or partly updated when a save failed midway.
          timer.end('generatingTS');
          generatingTsSpinner.fail();
          logger.error(err instanceof Error ? err.message : String(err));
        }
      }

      if (tsconfig?.config) {
        timer.start('compilingTS');
        compilingTsSpinner.start();

        if (process.env[COMPILE_IN_PRIMARY_ENV] === 'true' && process.send) {
          await compileInPrimary();
        } else {
          await cleanupDistDirectory({
            appDir: cwd,
            distDir: tsconfig?.config?.options?.outDir,
            logger,
            timer,
          });
          await tsUtils().compile(cwd, { configOptions: { ignoreDiagnostics: false } });
        }

        const compilingDuration = timer.end('compilingTS');
        compilingTsSpinner.text = `Compiling TS (${prettyTime(compilingDuration)})`;
        compilingTsSpinner.succeed();
      }

      ensureWatcher();

      const starting = strapiInstance.start();
      // start() resolves after the server listens. Tell the primary, so the worker it forks after
      // the next reload counts as a restart and drops `--open`.
      if (starting instanceof Promise) {
        starting.then(() => {
          process.send?.('started');
        });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Error during development: ${message}`);

      if (loadStrapiSpinner.isSpinning) {
        loadStrapiSpinner.fail();
      }
      // Fail any spinners that were left running.
      if (contextSpinner.isSpinning) {
        contextSpinner.fail();
      }
      if (compilingTsSpinner.isSpinning) {
        compilingTsSpinner.fail();
      }
      if (adminSpinner.isSpinning) {
        adminSpinner.fail();
      }
      if (generatingTsSpinner.isSpinning) {
        generatingTsSpinner.fail();
      }

      // The app was loaded (register, bootstrap, cron) but will not start.
      // Shut it down so it does not keep running jobs while we wait for a fix.
      // Destroy before starting the watcher: destroy removes every process listener.
      try {
        await stopApp();
      } catch (destroyError: unknown) {
        const destroyMessage =
          destroyError instanceof Error ? destroyError.message : String(destroyError);
        logger.error(`Error while stopping Strapi: ${destroyMessage}`);
        // destroy() stopped partway, so cron, the server or the database can still run.
        // Exit instead of keeping a half-destroyed app next to the one the next restart forks.
        // Like Strapi.stop(), tell the primary to exit too, or it would wait with no worker.
        process.send?.('stop');
        process.exit(1);
        return;
      }
      // destroy() called process.removeAllListeners(), which also removed the listener the cluster
      // module adds so a worker exits when its primary goes away. Add it back, or the worker
      // outlives a primary that exits or is killed.
      process.once('disconnect', () => process.exit(0));
      logger.warn(
        'Strapi is stopped. Fix the errors above, it will restart on the next file change.'
      );

      ensureWatcher();
    }
  }
};

/** Files bigger than this are compared by size and modification time, not by content. */
const MAX_HASHED_FILE_SIZE = 1024 * 1024;

/**
 * What tells whether a file changed: the SHA-256 of its content, or its size and modification time
 * when it is bigger than `MAX_HASHED_FILE_SIZE`. `null` when the file does not exist, `undefined`
 * when the path is not a file.
 */
const fingerprintFile = async (file: string): Promise<string | null | undefined> => {
  try {
    const stats = await stat(file);

    if (!stats.isFile()) {
      return undefined;
    }

    if (stats.size > MAX_HASHED_FILE_SIZE) {
      return `size:${stats.size},mtime:${stats.mtimeMs}`;
    }

    return createHash('sha256')
      .update(await readFile(file))
      .digest('hex');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
};

/** The fingerprint of each file, by absolute path. */
const fingerprintFiles = async (files: Iterable<string>) => {
  const fingerprints = new Map<string, string | null>();

  for (const file of files) {
    const fingerprint = await fingerprintFile(file).catch(() => undefined);

    if (fingerprint !== undefined) {
      fingerprints.set(file, fingerprint);
    }
  }

  return fingerprints;
};

/** The absolute path of every file the watcher lists, without its folders. */
const listWatchedFiles = (watcher: chokidarType.FSWatcher) => {
  const watched = watcher.getWatched();

  return Object.entries(watched).flatMap(([dir, names]) =>
    names.map((name) => path.join(dir, name)).filter((file) => !Object.hasOwn(watched, file))
  );
};

function startWatcher(
  strapiInstance: Awaited<ReturnType<typeof CreateStrapi>>,
  cwd: string,
  polling: boolean,
  logger: Logger,
  stopApp: () => Promise<void>
) {
  let fingerprintsAtResume: Promise<Map<string, string | null>> | undefined;
  // The files the watcher listed when ready and at each resume
  const listedFiles = new Set<string>();
  const filesChangedWhileNotWatching = new Set<string>();

  const isUnchangedSinceResume = async (file: string) => {
    if (fingerprintsAtResume === undefined) {
      return false;
    }

    const fingerprints = await fingerprintsAtResume;
    const fingerprint = await fingerprintFile(file).catch(() => undefined);

    return fingerprint === (fingerprints.get(file) ?? null);
  };

  const restart = async (file: string) => {
    // The primary is gone, there is nothing left to restart this worker.
    if (process.connected === false) {
      process.exit(0);
      return;
    }

    if (!strapiInstance.reload.isWatching) {
      filesChangedWhileNotWatching.add(file);
      return;
    }

    if (strapiInstance.reload.isReloading) {
      return;
    }

    if (await isUnchangedSinceResume(file)) {
      return;
    }

    if (strapiInstance.reload.isWatching && !strapiInstance.reload.isReloading) {
      strapiInstance.reload.isReloading = true;
      strapiInstance.reload();
    }
  };

  const watcher = chokidar()
    .watch(cwd, {
      ignoreInitial: true,
      usePolling: polling,
      ignored: [
        /(^|[/\\])\../, // dot files
        /tmp/,
        '**/src/admin/**',
        '**/src/plugins/**/admin/**',
        '**/dist/src/plugins/test/admin/**',
        '**/documentation',
        '**/documentation/**',
        '**/node_modules',
        '**/node_modules/**',
        '**/plugins.json',
        '**/build',
        '**/build/**',
        '**/log',
        '**/log/**',
        '**/logs',
        '**/logs/**',
        '**/*.log',
        '**/index.html',
        '**/public',
        '**/public/**',
        strapiInstance.dirs.static.public,
        utils().strings.joinBy('/', strapiInstance.dirs.static.public, '**'),
        '**/*.db*',
        '**/exports/**',
        '**/dist/**',
        '**/*.d.ts',
        '**/.yalc/**',
        '**/yalc.lock',
        // TODO v6: watch only src folder by default, and flip this to watchIncludeFiles
        ...strapiInstance.config.get('admin.watchIgnoreFiles', []),
      ],
    })
    .on('add', (file) => {
      strapiInstance.log.info(`File created: ${file}`);
      return restart(file);
    })
    .on('change', (file) => {
      strapiInstance.log.info(`File changed: ${file}`);
      return restart(file);
    })
    .on('unlink', (file) => {
      strapiInstance.log.info(`File deleted: ${file}`);
      return restart(file);
    });

  const addListedFiles = () => {
    listWatchedFiles(watcher).forEach((file) => listedFiles.add(file));
  };

  watcher.on('ready', addListedFiles);

  strapiInstance.reload.onResumeWatching(() => {
    addListedFiles();
    const files = new Set([...listedFiles, ...filesChangedWhileNotWatching]);
    filesChangedWhileNotWatching.clear();
    fingerprintsAtResume = fingerprintFiles(files);
  });

  process.on('message', async (message) => {
    switch (message) {
      case 'kill': {
        logger.debug(
          'child process has the kill message, destroying the strapi instance and sending the killed process message'
        );
        await watcher.close();

        await stopApp();

        process.send?.('killed');
        break;
      }
      default:
        break;
    }
  });
}

export { develop, getWorkerOpenOption };
export type { DevelopOptions };
