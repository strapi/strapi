import { randomBytes } from 'node:crypto';
import os from 'node:os';

import type { LazyValue } from './config/config';
import { getDeployer, type RunContext } from './deployer';
import { RunError } from './errors';
import { Host, Localhost } from './host/host';
import { matchesSelector, selectHosts } from './host/selector';
import { spawnProcess } from './process/spawn';
import { readLine } from './prompt';
import { buildRemoteCommand, buildRsyncArguments, getShell, type RsyncOptions } from './ssh/ssh';
import { Task, type TaskBody } from './task/task';
import { escapeShellArg } from './utils/shell';

export interface RunOptions {
  /** Directory to run in. Defaults to the one set by `cd()`. */
  cwd?: string;
  /** Environment variables for this command, added to the `env` config option. */
  env?: Record<string, string | number | boolean>;
  /** Seconds before the command fails. Defaults to the `default_timeout` option (300). Null for no limit. */
  timeout?: number | null;
  /** Seconds without output before the command fails. */
  idleTimeout?: number | null;
  /** Replaces `%secret%` in the command, and is never printed. */
  secret?: string;
  /** Prints the command output as it comes, at any verbosity. */
  realTimeOutput?: boolean;
  /** Returns the output instead of throwing when the command fails. */
  nothrow?: boolean;
  /** Never prints the output, at any verbosity. For commands that read secrets. */
  hideOutput?: boolean;
}

export interface TransferOptions extends RsyncOptions {
  timeout?: number | null;
}

type ConfigValue = unknown;

const requireContext = (fn: string): RunContext => {
  const context = getDeployer().currentContext();

  if (!context) {
    throw new Error(`${fn}() can only be called inside a task.`);
  }

  return context;
};

const currentConfig = () => getDeployer().currentContext()?.host.config ?? getDeployer().config;

const expandHome = (path: string) =>
  path === '~' || path.startsWith('~/') ? `${os.homedir()}${path.slice(1)}` : path;

/**
 * Applies a call to several hosts: `host('a', 'b').set('deploy_path', '~/cms')`.
 */
const createHostGroup = (hosts: Host[]): Host => {
  const proxy: Host = new Proxy(hosts[0], {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);

      if (typeof value !== 'function' || property === 'constructor') {
        return value;
      }

      return (...args: unknown[]) => {
        const results = hosts.map((host) =>
          (Reflect.get(host, property) as (...a: unknown[]) => unknown).apply(host, args)
        );
        return results[0] === hosts[0] ? proxy : results[0];
      };
    },
  });

  return proxy;
};

// ---------------------------------------------------------------------------
// Hosts
// ---------------------------------------------------------------------------

/**
 * Defines a host, or several hosts that share the following settings.
 */
export function host(...aliases: string[]): Host {
  if (aliases.length === 0) {
    throw new Error('host() needs at least one alias.');
  }

  const deployer = getDeployer();
  const hosts = aliases.map((alias) => {
    const existing = deployer.hosts.get(alias);
    if (existing) {
      return existing;
    }
    const created = new Host(alias, deployer.config);
    deployer.hosts.set(alias, created);
    return created;
  });

  return hosts.length === 1 ? hosts[0] : createHostGroup(hosts);
}

/**
 * Defines a host that runs commands on this machine instead of over SSH.
 */
export function localhost(...aliases: string[]): Host {
  const deployer = getDeployer();
  const hosts = (aliases.length > 0 ? aliases : ['localhost']).map((alias) => {
    const created = new Localhost(alias, deployer.config);
    deployer.hosts.set(alias, created);
    return created;
  });

  return hosts.length === 1 ? hosts[0] : createHostGroup(hosts);
}

/**
 * The host that runs the current task.
 */
export function currentHost(): Host {
  return requireContext('currentHost').host;
}

/**
 * Hosts that match a selector, such as `stage=production`.
 */
export function select(selector: string): Host[] {
  return selectHosts([...getDeployer().hosts.values()], selector);
}

/**
 * Hosts selected on the command line for this run.
 */
export function selectedHosts(): Host[] {
  return [...getDeployer().selectedHosts];
}

// ---------------------------------------------------------------------------
// Tasks and hooks
// ---------------------------------------------------------------------------

/**
 * Sets the description of the next task.
 */
export function desc(description: string) {
  getDeployer().pendingDescription = description;
}

/**
 * Defines a task with a body, defines a group task from a list of task names,
 * or returns an existing task when called with a name only.
 */
export function task(name: string, body?: TaskBody | string[]): Task {
  const deployer = getDeployer();

  if (body === undefined) {
    return deployer.getTask(name);
  }

  const previous = deployer.tasks.get(name);
  const created = new Task(name);

  // Redefining a task keeps the hooks other files attached to it.
  if (previous) {
    created.addBefore(...previous.before);
    created.addAfter(...previous.after);
    created.description = previous.description;
  }

  if (Array.isArray(body)) {
    created.setGroup(body);
  } else {
    created.setBody(body);
  }

  if (deployer.pendingDescription !== undefined) {
    created.desc(deployer.pendingDescription);
    deployer.pendingDescription = undefined;
  }

  created.source = deployer.currentSource;
  deployer.tasks.set(name, created);

  return created;
}

// Gives each inline hook its own task, so a second hook on a target never replaces the first.
let inlineHookCount = 0;

const hookTask = (kind: 'before' | 'after' | 'fail', target: string, hook: string | TaskBody) => {
  if (typeof hook === 'string') {
    return hook;
  }

  inlineHookCount += 1;
  const name = `${kind}:${target}:${inlineHookCount}`;
  task(name, hook).hidden();
  return name;
};

/**
 * Runs `hook` before `target`.
 */
export function before(target: string, hook: string | TaskBody) {
  const name = hookTask('before', target, hook);
  task(target).addBefore(name);
  return task(name);
}

/**
 * Runs `hook` after `target`.
 */
export function after(target: string, hook: string | TaskBody) {
  const name = hookTask('after', target, hook);
  task(target).addAfter(name);
  return task(name);
}

/**
 * Runs `hook` when `target` fails.
 */
export function fail(target: string, hook: string | TaskBody) {
  const name = hookTask('fail', target, hook);
  getDeployer().fail.set(target, name);
  return task(name);
}

/**
 * Runs a task, with its hooks, on the current host.
 */
export async function invoke(name: string): Promise<void> {
  const deployer = getDeployer();
  const context = requireContext('invoke');
  const { config } = context.host;

  // A cd() in an invoked task must not change the directory of the task that invoked it.
  const had = config.hasOwn('working_path');
  const previous = config.getRaw('working_path');

  try {
    for (const item of deployer.scriptManager.getTasks(name)) {
      if (item.selector && !matchesSelector(context.host, item.selector)) {
        continue;
      }

      if (item.body) {
        await deployer.context.run({ ...context, task: item.name }, () => item.body?.());
      }
    }
  } finally {
    if (had) {
      config.set('working_path', previous);
    } else {
      config.delete('working_path');
    }
  }
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/**
 * Sets a config option. Inside a task it applies to the current host only.
 * A function value is lazy: it runs the first time a host reads the option.
 */
export function set(key: string, value: ConfigValue | LazyValue) {
  currentConfig().set(key, value);
}

/**
 * Merges an array or object into a config option.
 */
export async function add(key: string, value: unknown[] | Record<string, unknown>) {
  const context = getDeployer().currentContext();
  if (context) {
    await context.host.config.add(key, value);
  } else {
    getDeployer().config.addSync(key, value);
  }
}

/**
 * Reads a config option for the current host, or the global value outside a task.
 */
export function get<T = unknown>(key: string, ...rest: [defaultValue?: T]): Promise<T> {
  return currentConfig().get<T>(key, ...rest);
}

export function has(key: string): boolean {
  return currentConfig().has(key);
}

/**
 * Replaces each `{{name}}` with the config option `name`.
 */
export function parse(text: string): Promise<string> {
  return currentConfig().parse(text);
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const toEnvScript = (env: Record<string, unknown>) =>
  Object.entries(env)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `export ${key}=${escapeShellArg(String(value))}; `)
    .join('');

const execute = async (
  target: Host,
  script: string,
  displayed: string,
  options: RunOptions,
  local: boolean
): Promise<string> => {
  const deployer = getDeployer();
  const { output } = deployer;
  const alias = target.alias;
  const timeout =
    options.timeout !== undefined
      ? options.timeout
      : await target.config.getOr<number | null>('default_timeout', 300);

  output.command(alias, displayed);

  const taskName = deployer.currentContext()?.task;
  const realTimeOutput =
    options.realTimeOutput ?? (taskName ? deployer.tasks.get(taskName)?.isVerbose : false);

  const onLine = (line: string) => {
    if (options.hideOutput) {
      return;
    }
    output.commandOutput(
      alias,
      options.secret ? line.split(options.secret).join('****') : line,
      realTimeOutput
    );
  };

  let file: string;
  let args: string[];

  if (local) {
    [file, ...args] = target.isLocal ? await getShell(target) : ['bash', '-s'];
  } else {
    file = 'ssh';
    args = await buildRemoteCommand(target);
    output.debug(`[${alias}] ssh ${args.join(' ')}`);
  }

  const result = await spawnProcess(file, args, {
    input: script,
    timeout,
    idleTimeout: options.idleTimeout,
    onLine,
  });

  if ((result.exitCode !== 0 || result.timedOut) && !options.nothrow) {
    const connectionFailed = !local && result.exitCode === 255;
    // The error message shows the output, so the secret is masked there too.
    const mask = (text: string) => {
      if (options.hideOutput) {
        return '';
      }
      return options.secret ? text.split(options.secret).join('****') : text;
    };
    throw new RunError({
      host: alias,
      command: connectionFailed ? `ssh ${await target.connectionString()}` : displayed,
      exitCode: result.exitCode,
      output: mask(result.stdout),
      errorOutput: mask(result.stderr),
      timedOut: result.timedOut,
    });
  }

  return result.stdout.trimEnd();
};

const buildScript = async (target: Host, command: string, options: RunOptions, local: boolean) => {
  const { config } = target;
  const parsed = await config.parse(command);
  let workingPath: string | undefined;
  if (options.cwd) {
    workingPath = await config.parse(options.cwd);
  } else if (!local && config.has('working_path')) {
    workingPath = await config.get<string>('working_path');
  }
  const env = {
    ...(await config.getOr<Record<string, unknown>>('env', {})),
    ...options.env,
  };

  let script = parsed;
  if (workingPath) {
    script = `cd ${workingPath} && (${script})`;
  }
  script = `${toEnvScript(env)}${script}`;

  const displayed = options.secret ? script.split('%secret%').join('****') : script;
  const actual = options.secret ? script.split('%secret%').join(options.secret) : script;

  return { displayed, actual };
};

/**
 * Runs a command on the current host and returns its output.
 */
export async function run(command: string, options: RunOptions = {}): Promise<string> {
  const { host: target } = requireContext('run');
  const { displayed, actual } = await buildScript(target, command, options, false);

  return execute(target, actual, displayed, options, target.isLocal);
}

/**
 * Runs a command on this machine and returns its output.
 */
export async function runLocally(command: string, options: RunOptions = {}): Promise<string> {
  const context = getDeployer().currentContext();
  const target = context?.host ?? new Localhost('local', getDeployer().config);
  const { displayed, actual } = await buildScript(target, command, options, true);

  return execute(target, actual, displayed, options, true);
}

const testScript = (command: string) => {
  const token = `+${randomBytes(6).toString('hex')}`;
  return { token, script: `if ${command}; then echo ${token}; fi` };
};

/**
 * Runs a condition on the current host: `await test('[ -d {{deploy_path}} ]')`.
 */
export async function test(command: string): Promise<boolean> {
  const { token, script } = testScript(command);
  return (await run(script)).trim() === token;
}

/**
 * Runs a condition on this machine.
 */
export async function testLocally(command: string): Promise<boolean> {
  const { token, script } = testScript(command);
  return (await runLocally(script)).trim() === token;
}

/**
 * Sets the directory that the next commands on this host run in.
 */
export async function cd(path: string) {
  const { host: target } = requireContext('cd');
  target.config.set('working_path', await target.config.parse(path));
}

/**
 * Runs the next commands on the current host as `user`, through sudo. Returns a function that
 * restores the previous user: `const restore = become('deployer'); …; restore();`.
 */
export function become(user: string): () => void {
  const { host: target } = requireContext('become');
  const had = target.config.hasOwn('become');
  const previous = target.config.getRaw('become');

  target.config.set('become', user);

  return () => {
    if (had) {
      target.config.set('become', previous);
    } else {
      target.config.delete('become');
    }
  };
}

/**
 * Runs `fn` with `path` as the working directory, then restores the previous one.
 */
export async function within<T>(path: string, fn: () => T | Promise<T>): Promise<T> {
  const { host: target } = requireContext('within');
  const had = target.config.hasOwn('working_path');
  const previous = target.config.getRaw('working_path');

  await cd(path);
  try {
    return await fn();
  } finally {
    if (had) {
      target.config.set('working_path', previous);
    } else {
      target.config.delete('working_path');
    }
  }
}

/**
 * Runs `fn` for each given host, one after the other, as if it were the current host.
 */
export async function on(
  targets: Host | Host[] | string,
  fn: (host: Host) => void | Promise<void>
): Promise<void> {
  const deployer = getDeployer();
  let list: Host[];
  if (typeof targets === 'string') {
    list = select(targets);
  } else {
    list = Array.isArray(targets) ? targets : [targets];
  }

  for (const target of list) {
    await deployer.context.run({ host: target, task: deployer.currentContext()?.task }, () =>
      fn(target)
    );
  }
}

const transfer = async (
  direction: 'upload' | 'download',
  source: string,
  destination: string,
  options: TransferOptions
) => {
  const { host: target } = requireContext(direction);
  const { output } = getDeployer();
  let from = await target.config.parse(source);
  let to = await target.config.parse(destination);

  if (target.isLocal) {
    from = expandHome(from);
    to = expandHome(to);
  } else if (direction === 'upload') {
    from = expandHome(from);
  } else {
    to = expandHome(to);
  }

  const args = await buildRsyncArguments(target, from, to, direction, options);
  output.command(target.alias, `rsync ${args.join(' ')}`);

  const result = await spawnProcess('rsync', args, {
    timeout: options.timeout ?? null,
    onLine: (line) => output.commandOutput(target.alias, line),
  });

  if (result.exitCode !== 0 || result.timedOut) {
    throw new RunError({
      host: target.alias,
      command: `rsync ${from} ${to}`,
      exitCode: result.exitCode,
      output: result.stdout,
      errorOutput: result.stderr,
      timedOut: result.timedOut,
    });
  }
};

/**
 * Copies files from this machine to the current host with rsync.
 */
export function upload(source: string, destination: string, options: TransferOptions = {}) {
  return transfer('upload', source, destination, options);
}

/**
 * Copies files from the current host to this machine with rsync.
 */
export function download(source: string, destination: string, options: TransferOptions = {}) {
  return transfer('download', source, destination, options);
}

/**
 * Whether a command exists on the current host.
 */
export function commandExist(command: string): Promise<boolean> {
  return test(`hash ${command} 2>/dev/null`);
}

/**
 * Whether a command's help mentions an option, such as `ln` and `--relative`.
 */
export function commandSupportsOption(command: string, option: string): Promise<boolean> {
  return test(
    // Help first: minimal images ship a `man` stub that exits 0 without the manual.
    `[[ $(${command} --help 2>&1 || ${command} -h 2>&1 || man ${command} 2>&1) =~ ${escapeShellArg(option)} ]]`
  );
}

/**
 * Full path of a command on the current host, or the name when `which` does not find it.
 */
export async function which(name: string): Promise<string> {
  const path = await run(
    `command -v ${escapeShellArg(name)} || which ${escapeShellArg(name)} || true`
  );
  return path.trim() || name;
}

/**
 * Current date and time in ISO 8601, without milliseconds.
 */
export function timestamp(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// ---------------------------------------------------------------------------
// Output and questions
// ---------------------------------------------------------------------------

const printParsed = async (
  kind: 'info' | 'warning' | 'writeln',
  message: string
): Promise<void> => {
  const deployer = getDeployer();
  const alias = deployer.currentContext()?.host.alias;
  const text = message.includes('{{') ? await parse(message) : message;
  deployer.output[kind](alias, text);
};

export function info(message: string) {
  return printParsed('info', message);
}

export function warning(message: string) {
  return printParsed('warning', message);
}

export function writeln(message: string) {
  return printParsed('writeln', message);
}

const questionPrefix = () => {
  const alias = getDeployer().currentContext()?.host.alias;
  return alias ? `[${alias}] ` : '';
};

/**
 * Asks a question. Returns `defaultValue` with `--no-interaction`.
 */
export async function ask(
  question: string,
  defaultValue = '',
  suggestions: string[] = []
): Promise<string> {
  if (!getDeployer().interactive) {
    return defaultValue;
  }

  const hint = suggestions.length > 0 ? ` (${suggestions.join(', ')})` : '';
  const shownDefault = defaultValue ? ` [${defaultValue}]` : '';
  const answer = await readLine(`${questionPrefix()}${question}${hint}${shownDefault} `);

  return answer.trim() || defaultValue;
}

/**
 * Asks a yes or no question.
 */
export async function askConfirmation(question: string, defaultValue = false): Promise<boolean> {
  if (!getDeployer().interactive) {
    return defaultValue;
  }

  const answer = await readLine(
    `${questionPrefix()}${question} ${defaultValue ? '[Y/n]' : '[y/N]'} `
  );
  const normalised = answer.trim().toLowerCase();

  if (!normalised) {
    return defaultValue;
  }

  return normalised === 'y' || normalised === 'yes';
}

/**
 * Asks the user to pick one choice, or several with `multiselect` (comma-separated answer).
 */
export async function askChoice(
  question: string,
  choices: string[] | Record<string, string>,
  defaultValue?: string,
  multiselect = false
): Promise<string | string[]> {
  const entries = Array.isArray(choices)
    ? choices.map((choice) => [choice, choice] as const)
    : Object.entries(choices);

  if (entries.length === 0) {
    throw new Error('askChoice() needs at least one choice.');
  }

  const fallback = defaultValue ?? entries[0][0];

  if (!getDeployer().interactive) {
    return multiselect ? [fallback] : fallback;
  }

  const list = entries.map(
    ([key, label], index) => `  [${index}] ${label === key ? key : `${key}: ${label}`}`
  );
  const { output } = getDeployer();
  output.line(`${questionPrefix()}${question} [${fallback}]`);
  list.forEach((line) => output.line(line));

  const resolveOne = (answer: string): string => {
    const trimmed = answer.trim();
    if (/^\d+$/.test(trimmed) && entries[Number(trimmed)]) {
      return entries[Number(trimmed)][0];
    }
    const found = entries.find(([key]) => key === trimmed);
    if (!found) {
      throw new Error(`Value "${trimmed}" is not one of the choices.`);
    }
    return found[0];
  };

  for (;;) {
    const answer = (await readLine('> ')).trim();

    try {
      if (!answer) {
        return multiselect ? [fallback] : fallback;
      }
      return multiselect ? answer.split(',').map(resolveOne) : resolveOne(answer);
    } catch (error) {
      output.error((error as Error).message);
    }
  }
}

/**
 * Asks for a secret. The answer is not shown while the user types it.
 */
export async function askHiddenResponse(question: string): Promise<string> {
  if (!getDeployer().interactive) {
    throw new Error(`The question "${question}" needs an answer, but interaction is off.`);
  }

  return (await readLine(`${questionPrefix()}${question} `, { hidden: true })).trim();
}
