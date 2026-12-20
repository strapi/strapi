import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

import { Command } from 'commander';
import YAML from 'yaml';

import { askChoice, run, test } from '../api';
import { getDeployer } from '../deployer';
import { Master } from '../executor/master';
import { renderPlan, renderTable } from '../executor/planner';
import type { Host } from '../host/host';
import { buildSshArguments } from '../ssh/ssh';
import type { TaskTreeNode } from '../task/script-manager';
import { Task } from '../task/task';
import {
  addBaseOptions,
  addCommonOptions,
  applyOutputOptions,
  handleErrors,
  parseLimit,
  prepareRun,
  type CommonOptions,
} from './options';

const errors = <Args extends unknown[]>(action: (...args: Args) => Promise<void>) =>
  handleErrors(getDeployer, action);

/**
 * `strapi dep <task> [selector...]`: runs a task and its hooks on the selected hosts.
 */
export const createTaskCommand = (task: Task) =>
  addCommonOptions(
    new Command(task.name)
      .description(task.description || (task.group ? `Runs ${task.group.join(', ')}` : ''))
      .argument('[selector...]', 'Hosts to run on, such as stage=production')
  ).action(
    errors(async (selector: string[], options: CommonOptions) => {
      const deployer = getDeployer();
      const hosts = await prepareRun(deployer, selector, options);

      if (options.plan) {
        deployer.output.line(await renderPlan(deployer.scriptManager.getTasks(task.name), hosts));
        return;
      }

      const result = await new Master(deployer).run(task.name, hosts, {
        limit: parseLimit(options.limit),
      });

      if (!result.ok) {
        process.exitCode = 1;
      }
    })
  );

/**
 * `strapi dep run <command> [selector...]`: runs a shell command on the selected hosts.
 */
export const createRunCommand = () =>
  addCommonOptions(
    new Command('run')
      .description('Runs a shell command on hosts, in the current release when there is one')
      .argument('<command>', 'Command to run')
      .argument('[selector...]', 'Hosts to run on, such as stage=production')
      .option('--timeout <seconds>', 'Seconds before the command fails'),
    { withPlan: false }
  ).action(
    errors(
      async (
        command: string,
        selector: string[],
        options: CommonOptions & { timeout?: string }
      ) => {
        const deployer = getDeployer();
        const hosts = await prepareRun(deployer, selector, options);
        const timeout = options.timeout ? Number(options.timeout) : undefined;

        const runTask = new Task('run').setBody(async () => {
          const { host } = deployer.currentContext()!;
          if (host.has('deploy_path') && (await test('[ -d {{current_path}} ]'))) {
            host.config.set('working_path', await host.config.parse('{{current_path}}'));
          }
          await run(command, { realTimeOutput: true, timeout });
        });

        const failures = await new Master(deployer).runTask(runTask, hosts, {
          limit: parseLimit(options.limit),
        });
        failures.forEach((error) => deployer.output.error(error.message));
        if (failures.length > 0) {
          process.exitCode = 1;
        }
      }
    )
  );

/**
 * `strapi dep ssh [host]`: opens a shell on a host, in the current release.
 */
export const createSshCommand = () =>
  addCommonOptions(
    new Command('ssh')
      .description('Opens a shell on a host, in the current release')
      .argument('[host]', 'Host alias'),
    { withPlan: false }
  ).action(
    errors(async (alias: string | undefined, options: CommonOptions) => {
      const deployer = getDeployer();
      let target: Host;

      if (alias) {
        await prepareRun(deployer, [], { ...options, hosts: alias });
        target = deployer.getHost(alias);
      } else {
        const hosts = await prepareRun(deployer, [], options);
        if (hosts.length === 1) {
          target = hosts[0];
        } else {
          const chosen = await askChoice(
            'Select a host',
            hosts.map((host) => host.alias)
          );
          target = deployer.getHost(String(chosen));
        }
      }

      const directory = target.has('deploy_path')
        ? await deployer.context.run({ host: target }, () =>
            target.config.parse('{{current_path}}')
          )
        : '';
      const cdCommand = directory ? `cd ${directory} 2>/dev/null; ` : '';

      const [file, args] = target.isLocal
        ? [process.env.SHELL || 'bash', ['-l']]
        : [
            'ssh',
            [
              ...(await buildSshArguments(target)),
              '-t',
              await target.connectionString(),
              `${cdCommand}exec $SHELL -l`,
            ],
          ];

      // Before the first deploy the current release does not exist: open the shell where it is.
      const localDirectory =
        target.isLocal && directory ? directory.replace(/^~(?=\/|$)/, process.env.HOME ?? '~') : '';
      const cwd = localDirectory && existsSync(localDirectory) ? localDirectory : undefined;

      await new Promise<void>((resolve, reject) => {
        const child = spawn(file, args, { stdio: 'inherit', cwd });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code && code !== 0) {
            process.exitCode = code;
          }
          resolve();
        });
      });
    })
  );

const renderTree = (node: TaskTreeNode, prefix = '', last = true, root = true): string[] => {
  const label = node.hook ? `${node.name}  // ${node.hook}` : node.name;
  const lines = [root ? label : `${prefix}${last ? '└── ' : '├── '}${label}`];
  const childPrefix = root ? '' : `${prefix}${last ? '    ' : '│   '}`;

  node.children.forEach((child, index) => {
    lines.push(...renderTree(child, childPrefix, index === node.children.length - 1, false));
  });

  return lines;
};

/**
 * `strapi dep tree <task>`: shows the tasks that a task runs, with hooks.
 */
export const createTreeCommand = () =>
  addBaseOptions(
    new Command('tree')
      .description('Shows the task tree of a task, with its hooks')
      .argument('<task>', 'Task name')
  ).action(
    errors(async (name: string, options: CommonOptions) => {
      const deployer = getDeployer();
      applyOutputOptions(deployer, options);
      deployer.output.line(`The task tree for ${name}:`);
      renderTree(deployer.scriptManager.getTree(name)).forEach((line) =>
        deployer.output.line(line)
      );
    })
  );

/** Option names whose values `config` never resolves or prints, such as `db_password`. */
export const isSecretOption = (key: string): boolean =>
  /(^|_)(password|passphrase|secret|token)$/i.test(key);

/**
 * `strapi dep config [selector...]`: shows the resolved config of each selected host.
 */
export const createConfigCommand = () =>
  addCommonOptions(
    new Command('config')
      .description('Shows the config of hosts. Lazy options that run commands connect to the hosts')
      .argument('[selector...]', 'Hosts, such as stage=production')
      .option('--format <format>', 'yaml or json', 'yaml'),
    { withPlan: false }
  ).action(
    errors(async (selector: string[], options: CommonOptions & { format?: string }) => {
      const deployer = getDeployer();
      const hosts = await prepareRun(deployer, selector, options);
      const result: Record<string, Record<string, unknown>> = {};

      for (const host of hosts) {
        const values: Record<string, unknown> = {};
        await deployer.context.run({ host }, async () => {
          for (const key of host.config.keys()) {
            // Secret options are not resolved: a lazy one can ask for a password or read it
            // from the server, and the output often ends up in a terminal log or CI log.
            if (isSecretOption(key)) {
              values[key] = '<hidden>';
              continue;
            }
            try {
              values[key] = await host.config.get(key);
            } catch (error) {
              deployer.output.debug(`[${host.alias}] ${key}: ${(error as Error).message}`);
            }
          }
        });
        result[host.alias] = values;
      }

      if (options.format === 'json') {
        deployer.output.line(JSON.stringify(result, null, 2));
      } else if (options.format === 'yaml') {
        deployer.output.line(YAML.stringify(result).trimEnd());
      } else {
        throw new Error(`Unknown format "${options.format}": use yaml or json.`);
      }
    })
  );

/**
 * `strapi dep hosts`: lists the defined hosts.
 */
export const createHostsCommand = () =>
  addBaseOptions(new Command('hosts').description('Lists the hosts of the deploy file')).action(
    errors(async (options: CommonOptions) => {
      const deployer = getDeployer();
      applyOutputOptions(deployer, options);
      const rows: string[][] = [];

      for (const host of deployer.hosts.values()) {
        const labels = Object.entries(host.getLabels())
          .filter(([key]) => key !== 'alias')
          .map(([key, value]) => `${key}=${value}`)
          .join(' ');
        rows.push([
          host.alias,
          host.isLocal ? 'localhost' : String(host.config.getRaw('hostname') ?? ''),
          String(host.config.getRaw('remote_user') ?? ''),
          String(host.config.getRaw('port') ?? ''),
          String(host.config.getRaw('deploy_path') ?? ''),
          labels,
        ]);
      }

      deployer.output.line(
        renderTable(['Alias', 'Hostname', 'Remote user', 'Port', 'Deploy path', 'Labels'], rows)
      );
    })
  );

/**
 * `strapi dep list`: lists the tasks with their descriptions.
 */
export const createListCommand = () =>
  addBaseOptions(
    new Command('list')
      .description('Lists the deployer tasks')
      .option('--all', 'Include hidden tasks')
  ).action(
    errors(async (options: CommonOptions & { all?: boolean }) => {
      const deployer = getDeployer();
      applyOutputOptions(deployer, options);
      const rows = [...deployer.tasks.values()]
        .filter((task) => options.all || !task.isHidden)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((task) => [task.name, task.description]);

      deployer.output.line(renderTable(['Task', 'Description'], rows));
    })
  );
