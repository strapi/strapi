import { Command } from 'commander';

import { askChoice } from '../api';
import type { Deployer } from '../deployer';
import type { Host } from '../host/host';
import { selectHosts } from '../host/selector';
import { Output, Verbosity } from '../output';

export interface CommonOptions {
  option?: string[];
  hosts?: string;
  roles?: string;
  limit?: string;
  plan?: boolean;
  file?: string;
  verbose?: number;
  interaction?: boolean;
  ansi?: boolean;
  branch?: string;
  tag?: string;
  revision?: string;
}

const collect = (value: string, previous: string[] = []) => [...previous, value];
const increase = (_value: unknown, previous: number) => previous + 1;

/**
 * Options that every `strapi dep` command accepts. `-v` is taken by `strapi --version`,
 * so verbosity is `-V`, `-VV`, `-VVV`.
 */
export const addBaseOptions = (command: Command) =>
  command
    .option(
      '-f, --file <path>',
      'Deploy file to use instead of deploy.ts, deploy.js or deploy.yaml'
    )
    .option(
      '-V, --verbose',
      'More output: -V shows commands, -VV their output, -VVV debug',
      increase,
      0
    )
    .option('-n, --no-interaction', 'Do not ask questions: use default answers')
    .option('--no-ansi', 'Disable colours');

/**
 * Applies the output options of a command that selects no hosts.
 */
export const applyOutputOptions = (deployer: Deployer, options: CommonOptions) => {
  deployer.output = new Output({
    verbosity: Math.min(options.verbose ?? 0, Verbosity.Debug),
    ansi: options.ansi,
  });
  deployer.interactive = options.interaction !== false && Boolean(process.stdin.isTTY);
};

/**
 * Options of commands that run on hosts, as in Deployer.
 */
export const addCommonOptions = (command: Command, { withPlan = true } = {}) => {
  addBaseOptions(command)
    .option(
      '-o, --option <key=value>',
      'Set a config option, for example -o keep_releases=3',
      collect
    )
    .option('--hosts <aliases>', 'Run on these hosts, comma-separated')
    .option('--roles <roles>', 'Run on hosts with these "role" labels, comma-separated')
    .option('-l, --limit <number>', 'Most hosts that run a task at the same time');

  if (withPlan) {
    command
      .option('--plan', 'Show which tasks run on which hosts, without running them')
      .option('--branch <branch>', 'Git branch to deploy')
      .option('--tag <tag>', 'Git tag to deploy')
      .option('--revision <revision>', 'Git revision to deploy');
  }

  return command;
};

/**
 * Reads `-o key=value`. `true` and `false` become booleans, as in Deployer.
 */
export const parseOptionValues = (options: string[] = []): Record<string, unknown> => {
  const values: Record<string, unknown> = {};

  for (const option of options) {
    const index = option.indexOf('=');
    if (index <= 0) {
      throw new Error(`The option "${option}" must look like key=value.`);
    }
    const key = option.slice(0, index).trim();
    const raw = option.slice(index + 1);
    if (raw === 'true' || raw === 'false') {
      values[key] = raw === 'true';
    } else {
      values[key] = raw;
    }
  }

  return values;
};

/**
 * Applies the output and interaction options, then picks the hosts for this run.
 */
export const prepareRun = async (
  deployer: Deployer,
  selector: string[],
  options: CommonOptions
): Promise<Host[]> => {
  applyOutputOptions(deployer, options);
  deployer.input = { branch: options.branch, tag: options.tag, revision: options.revision };

  const all = [...deployer.hosts.values()];
  if (all.length === 0) {
    throw new Error(
      "No hosts are defined. Add one in the deploy file, for example: host('cms.example.com')."
    );
  }

  let hosts: Host[];
  let description = 'the default selection';

  if (options.hosts) {
    hosts = options.hosts
      .split(',')
      .map((alias) => alias.trim())
      .filter(Boolean)
      .map((alias) => deployer.getHost(alias));
  } else if (selector.length > 0) {
    description = `"${selector.join(' ')}"`;
    hosts = selectHosts(all, selector);
  } else if (options.roles) {
    description = `the roles "${options.roles}"`;
    hosts = selectHosts(
      all,
      options.roles.split(',').map((role) => `role=${role.trim()}`)
    );
  } else {
    const defaultSelector = await deployer.config.getOr<string | undefined>(
      'default_selector',
      undefined
    );

    if (defaultSelector) {
      description = `the default selector "${defaultSelector}"`;
      hosts = selectHosts(all, defaultSelector);
    } else if (all.length === 1) {
      hosts = all;
    } else if (deployer.interactive) {
      const answer = await askChoice(
        'Select hosts',
        ['all', ...all.map((host) => host.alias)],
        'all',
        true
      );
      const chosen = Array.isArray(answer) ? answer : [answer];
      hosts = chosen.includes('all') ? all : chosen.map((alias) => deployer.getHost(alias));
    } else {
      throw new Error(
        'Several hosts are defined: add a selector, such as stage=production, or set the "default_selector" config option.'
      );
    }
  }

  if (hosts.length === 0) {
    throw new Error(`No host matches ${description}.`);
  }

  const overrides = parseOptionValues(options.option);
  for (const host of hosts) {
    for (const [key, value] of Object.entries(overrides)) {
      host.set(key, value);
    }
    if (options.branch) {
      host.set('branch', options.branch);
    }
  }

  deployer.selectedHosts = hosts;

  return hosts;
};

export const parseLimit = (limit?: string): number | undefined => {
  if (limit === undefined) {
    return undefined;
  }
  const value = Number.parseInt(limit, 10);
  if (!Number.isFinite(value) || value < 1) {
    throw new Error(`--limit must be a positive number, not "${limit}".`);
  }
  return value;
};

/**
 * Runs a command action, prints its error and sets a failing exit code.
 */
export const handleErrors =
  <Args extends unknown[]>(deployer: () => Deployer, action: (...args: Args) => Promise<void>) =>
  async (...args: Args) => {
    try {
      await action(...args);
    } catch (error) {
      deployer().output.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  };
