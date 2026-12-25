
import cluster, { type Worker } from 'node:cluster';
import { availableParallelism } from 'node:os';
import type { Core } from '@strapi/types';

// External process managers and the development reloader also use child processes.
export const isPrimary = () => !cluster.isWorker || process.env.STRAPI_BUILTIN_WORKER !== '1';

export const workerCount = (workers: number, capacity = availableParallelism()) => {
  if (!Number.isSafeInteger(workers) || workers < 0) {
    throw new Error('server.cluster.workers must be a non-negative integer');
  }

  return workers || Math.max(1, capacity - 1);
};

export const createClusterService = (strapi: Core.Strapi) => {
  const workers = new Set<Worker>();
  let target = 0;
  let starting = false;
  let stopping = false;
  let retry: NodeJS.Timeout | undefined;
  let failures = 0;

  // Start one worker at a time so bootstrap and schema checks do not run in parallel.
  const launch = () => {
    if (stopping || starting || retry || workers.size >= target) {
      return;
    }

    const worker = cluster.fork({ STRAPI_BUILTIN_WORKER: '1' });
    workers.add(worker);
    starting = true;
    let ready = false;
    const spawned = Date.now();

    worker.once('listening', () => {
      ready = true;
      starting = false;
      launch();
    });

    worker.once('exit', () => {
      workers.delete(worker);
      if (!ready) {
        starting = false;
      }

      if (stopping || retry) {
        return;
      }

      failures = ready && Date.now() - spawned > 60000 ? 0 : failures + 1;
      const delay = Math.min(30000, 500 * 2 ** Math.min(failures, 6));
      strapi.log.warn(`Cluster worker ${worker.id} exited. Retrying in ${delay}ms.`);
      retry = setTimeout(() => {
        retry = undefined;
        launch();
      }, delay);
    });
  };

  return {
    // Only the supervising process skips HTTP listen.
    start() {
      if (
        !cluster.isPrimary ||
        strapi.config.get('autoReload') ||
        strapi.config.get('server.cluster.enabled') !== true
      ) {
        return false;
      }

      if (!target) {
        target = workerCount(strapi.config.get('server.cluster.workers', 0));
        launch();
      }

      return true;
    },

    async destroy() {
      stopping = true;
      clearTimeout(retry);
      await Promise.all(
        Array.from(workers, (worker) => {
          return new Promise<void>((resolve) => {
            const timeout = setTimeout(() => worker.process.kill('SIGKILL'), 10000);
            worker.once('exit', () => {
              clearTimeout(timeout);
              resolve();
            });
            worker.process.kill('SIGTERM');
          });
        })
      );
    },
  };
};
