import { AsyncLocalStorage } from 'node:async_hooks';

import { Config } from './config/config';
import { Host } from './host/host';
import { Output } from './output';
import { ScriptManager } from './task/script-manager';
import { Task } from './task/task';

export interface RunContext {
  host: Host;
  /** Name of the task that runs, for messages. */
  task?: string;
}

/**
 * Values from the command line that recipes read, such as `--branch`.
 */
export interface Input {
  branch?: string;
  tag?: string;
  revision?: string;
  [key: string]: string | boolean | undefined;
}

/**
 * All state of one deployer run: global config, hosts, tasks, hooks and the CLI input.
 */
export class Deployer {
  config = new Config();

  hosts = new Map<string, Host>();

  tasks = new Map<string, Task>();

  /** `fail('deploy', 'deploy:failed')`: task to run when the given task fails. */
  fail = new Map<string, string>();

  /**
   * Tasks to run on every host when a command stops on a GracefulShutdownError, such as a deploy
   * that finds another deploy's lock. The common recipe uses it to remove the locks this run took
   * on the other hosts.
   */
  cleanupOnStop = new Set<string>();

  /** Recipes and files already imported, so each one registers once. */
  imported = new Set<string>();

  output = new Output();

  interactive = Boolean(process.stdin.isTTY);

  input: Input = {};

  /** Hosts selected on the command line for the current run. */
  selectedHosts: Host[] = [];

  /** File the next task definitions come from, for `strapi dep list`. */
  currentSource?: string;

  /** Description set by `desc()` for the next task. */
  pendingDescription?: string;

  readonly context = new AsyncLocalStorage<RunContext>();

  readonly scriptManager = new ScriptManager((name) => this.getTask(name));

  getTask(name: string): Task {
    const task = this.tasks.get(name);

    if (!task) {
      const suggestions = [...this.tasks.keys()].filter(
        (candidate) => candidate.includes(name) || name.includes(candidate)
      );
      const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(', ')}?` : '';
      throw new Error(`Task "${name}" is not defined.${hint}`);
    }

    return task;
  }

  getHost(alias: string): Host {
    const host = this.hosts.get(alias);

    if (!host) {
      throw new Error(`Host "${alias}" is not defined.`);
    }

    return host;
  }

  currentContext(): RunContext | undefined {
    return this.context.getStore();
  }
}

const KEY = Symbol.for('strapi.deployer');

type GlobalWithDeployer = typeof globalThis & { [KEY]?: Deployer };

/**
 * The deployer of this process. The deploy file and the strapi CLI may load this package
 * through different entry points (CommonJS and ES module), so the instance lives on globalThis.
 */
export const getDeployer = (): Deployer => {
  const store = globalThis as GlobalWithDeployer;

  if (!store[KEY]) {
    store[KEY] = new Deployer();
  }

  return store[KEY];
};

/**
 * Starts from an empty deployer. For tests, and before loading another deploy file.
 */
export const resetDeployer = (): Deployer => {
  const store = globalThis as GlobalWithDeployer;
  store[KEY] = new Deployer();
  return store[KEY];
};
