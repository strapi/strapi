import type { Deployer } from '../deployer';
import { GracefulShutdownError } from '../errors';
import type { Host } from '../host/host';
import { matchesSelector } from '../host/selector';
import type { Task } from '../task/task';

export interface RunPlanOptions {
  /** Most hosts that run a task at the same time. Unset means all hosts at once. */
  limit?: number;
}

export interface RunResult {
  ok: boolean;
  /** The task that failed, if any. */
  failedTask?: string;
  error?: Error;
}

/**
 * Runs `fn` for each item with at most `limit` running at the same time.
 * Collects every error instead of stopping at the first.
 */
const runLimited = async <T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>
): Promise<Error[]> => {
  const errors: Error[] = [];
  let index = 0;

  const worker = async () => {
    while (index < items.length) {
      const item = items[index];
      index += 1;
      try {
        await fn(item);
      } catch (error) {
        errors.push(error instanceof Error ? error : new Error(String(error)));
      }
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));

  return errors;
};

/**
 * The hosts that run a task: those that match its selector, then one host for `once()`,
 * or one host per hostname for `oncePerNode()`.
 */
export const hostsForTask = async (task: Task, hosts: Host[]): Promise<Host[]> => {
  let selected = task.selector
    ? hosts.filter((host) => matchesSelector(host, task.selector!))
    : hosts;

  if (task.isOnce) {
    selected = selected.slice(0, 1);
  } else if (task.isOncePerNode) {
    const seen = new Set<string>();
    const unique: Host[] = [];
    for (const host of selected) {
      const hostname = await host.getHostname();
      if (!seen.has(hostname)) {
        seen.add(hostname);
        unique.push(host);
      }
    }
    selected = unique;
  }

  return selected;
};

/**
 * Runs each task of a plan on its hosts. All hosts finish a task before the next task starts,
 * as in Deployer. On failure, runs the fail hook of the task (or of the command) on all hosts.
 */
export class Master {
  private readonly deployer: Deployer;

  constructor(deployer: Deployer) {
    this.deployer = deployer;
  }

  async runTask(task: Task, hosts: Host[], options: RunPlanOptions = {}): Promise<Error[]> {
    const { output, context } = this.deployer;
    const targets = await hostsForTask(task, hosts);

    if (targets.length === 0 || !task.body) {
      return [];
    }

    output.task(task.name);

    const limit = task.limitValue ?? options.limit ?? targets.length;

    return runLimited(targets, limit, (host) =>
      context.run({ host, task: task.name }, async () => {
        // Each task starts in no directory: a cd() in one task does not leak into the next.
        host.config.delete('working_path');
        try {
          await task.body?.();
        } catch (error) {
          // Name the host in every error. Command errors already start with it.
          if (error instanceof Error && !error.message.startsWith(`[${host.alias}]`)) {
            error.message = `[${host.alias}] ${error.message}`;
          }
          throw error;
        }
      })
    );
  }

  async run(command: string, hosts: Host[], options: RunPlanOptions = {}): Promise<RunResult> {
    const plan = this.deployer.scriptManager.getTasks(command);

    for (const task of plan) {
      const errors = await this.runTask(task, hosts, options);

      if (errors.length > 0) {
        this.report(errors);

        const graceful = errors.every((error) => error instanceof GracefulShutdownError);
        if (graceful) {
          await this.runCleanup(hosts, options);
        } else {
          await this.runFailHooks(command, task.name, hosts, options);
        }

        return { ok: false, failedTask: task.name, error: errors[0] };
      }
    }

    return { ok: true };
  }

  private report(errors: Error[]) {
    for (const error of errors) {
      this.deployer.output.error(error.message);
      if (this.deployer.output.isVerbose(3) && error.stack) {
        this.deployer.output.debug(error.stack);
      }
    }
  }

  private async runCleanup(hosts: Host[], options: RunPlanOptions) {
    for (const name of this.deployer.cleanupOnStop) {
      if (!this.deployer.tasks.has(name)) {
        continue;
      }
      for (const task of this.deployer.scriptManager.getTasks(name)) {
        const errors = await this.runTask(task, hosts, options);
        this.report(errors);
      }
    }
  }

  private async runFailHooks(
    command: string,
    failedTask: string,
    hosts: Host[],
    options: RunPlanOptions
  ) {
    const names = [...new Set([failedTask, command])]
      .map((name) => this.deployer.fail.get(name))
      .filter((name): name is string => Boolean(name));

    for (const name of new Set(names)) {
      for (const task of this.deployer.scriptManager.getTasks(name)) {
        const errors = await this.runTask(task, hosts, options);
        this.report(errors);
      }
    }
  }
}
