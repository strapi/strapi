import YAML from 'yaml';

import {
  after,
  before,
  cd,
  download,
  fail,
  host,
  info,
  invoke,
  localhost,
  run,
  runLocally,
  set,
  task,
  upload,
  warning,
  writeln,
  type RunOptions,
} from '../api';
import { ConfigError } from '../errors';
import type { Host } from '../host/host';
import type { Task } from '../task/task';

type YamlMap = Record<string, unknown>;

const TOP_LEVEL_KEYS = ['import', 'config', 'hosts', 'tasks', 'before', 'after', 'fail'];
const MODIFIER_KEYS = ['desc', 'once', 'once_per_node', 'hidden', 'verbose', 'limit', 'select'];
const RUN_OPTION_KEYS = [
  'cwd',
  'timeout',
  'idle_timeout',
  'secret',
  'env',
  'real_time_output',
  'nothrow',
];
const ACTION_KEYS = [
  'cd',
  'run',
  'run_locally',
  'script',
  'upload',
  'download',
  'invoke',
  'info',
  'warning',
  'writeln',
];

const isMap = (value: unknown): value is YamlMap =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toList = (value: unknown, where: string): string[] => {
  if (typeof value === 'string') {
    return [value];
  }
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value;
  }
  throw new ConfigError(`${where} must be a string or a list of strings.`);
};

const runOptions = (step: YamlMap): RunOptions => {
  const options: RunOptions = {};
  if (step.cwd !== undefined) options.cwd = String(step.cwd);
  if (step.timeout !== undefined)
    options.timeout = step.timeout === null ? null : Number(step.timeout);
  if (step.idle_timeout !== undefined) options.idleTimeout = Number(step.idle_timeout);
  if (step.secret !== undefined) options.secret = String(step.secret);
  if (isMap(step.env)) options.env = step.env as Record<string, string>;
  if (step.real_time_output !== undefined) options.realTimeOutput = Boolean(step.real_time_output);
  if (step.nothrow !== undefined) options.nothrow = Boolean(step.nothrow);
  return options;
};

const transferArgs = (value: unknown, where: string) => {
  if (!isMap(value) || typeof value.src !== 'string' || typeof value.dest !== 'string') {
    throw new ConfigError(`${where} needs "src" and "dest".`);
  }
  return { src: value.src, dest: value.dest };
};

type Step = () => Promise<unknown>;

const compileStep = (taskName: string, step: YamlMap, index: number): Step | undefined => {
  const where = `tasks.${taskName}[${index}]`;
  const known = new Set([...MODIFIER_KEYS, ...RUN_OPTION_KEYS, ...ACTION_KEYS]);
  const unknown = Object.keys(step).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    throw new ConfigError(`${where} has unknown keys: ${unknown.join(', ')}.`);
  }

  const actions = ACTION_KEYS.filter((key) => step[key] !== undefined);
  if (actions.length > 1) {
    throw new ConfigError(`${where} has more than one action: ${actions.join(', ')}.`);
  }

  const options = runOptions(step);

  switch (actions[0]) {
    case 'cd':
      return () => cd(String(step.cd));
    case 'run':
      return () => run(String(step.run), options);
    case 'run_locally':
      return () => runLocally(String(step.run_locally), options);
    case 'script': {
      const commands = toList(step.script, `${where}.script`);
      return async () => {
        for (const command of commands) {
          await run(command, options);
        }
      };
    }
    case 'upload': {
      const { src, dest } = transferArgs(step.upload, `${where}.upload`);
      return () => upload(src, dest);
    }
    case 'download': {
      const { src, dest } = transferArgs(step.download, `${where}.download`);
      return () => download(src, dest);
    }
    case 'invoke':
      return () => invoke(String(step.invoke));
    case 'info':
      return () => info(String(step.info));
    case 'warning':
      return () => warning(String(step.warning));
    case 'writeln':
      return () => writeln(String(step.writeln));
    default:
      return undefined;
  }
};

const applyModifiers = (target: Task, step: YamlMap) => {
  if (step.desc !== undefined) target.desc(String(step.desc));
  if (step.once !== undefined) target.once(Boolean(step.once));
  if (step.once_per_node !== undefined) target.oncePerNode(Boolean(step.once_per_node));
  if (step.hidden !== undefined) target.hidden(Boolean(step.hidden));
  if (step.verbose !== undefined) target.verbose(Boolean(step.verbose));
  if (step.limit !== undefined) target.limit(Number(step.limit));
  if (step.select !== undefined) target.select(String(step.select));
};

const defineTask = (name: string, definition: unknown) => {
  if (!Array.isArray(definition)) {
    throw new ConfigError(`tasks.${name} must be a list of steps or a list of task names.`);
  }

  // A list of task names is a group task.
  if (definition.every((item) => typeof item === 'string')) {
    task(name, definition as string[]);
    return;
  }

  const steps: YamlMap[] = definition.map((item, index) => {
    if (!isMap(item)) {
      throw new ConfigError(`tasks.${name}[${index}] must be a map, such as "- run: npm test".`);
    }
    return item;
  });

  const compiled = steps
    .map((step, index) => compileStep(name, step, index))
    .filter((step): step is Step => step !== undefined);

  const created = task(name, async () => {
    for (const step of compiled) {
      await step();
    }
  });

  steps.forEach((step) => applyModifiers(created, step));
};

const defineHost = (alias: string, settings: unknown) => {
  const values = settings === null || settings === undefined ? {} : settings;
  if (!isMap(values)) {
    throw new ConfigError(`hosts.${alias} must be a map of config options.`);
  }

  const { local, ...rest } = values;
  const target: Host = local ? localhost(alias) : host(alias);

  for (const [key, value] of Object.entries(rest)) {
    target.set(key, value);
  }
};

const defineHooks = (kind: 'before' | 'after' | 'fail', hooks: unknown) => {
  if (!isMap(hooks)) {
    throw new ConfigError(`${kind} must be a map of task names.`);
  }

  for (const [target, value] of Object.entries(hooks)) {
    for (const hook of toList(value, `${kind}.${target}`)) {
      if (kind === 'before') before(target, hook);
      else if (kind === 'after') after(target, hook);
      else fail(target, hook);
    }
  }
};

/**
 * Loads a deploy.yaml, Deployer's YAML format:
 *
 * ```yaml
 * import:
 *   - deploy/tasks.yaml
 * config:
 *   repository: git@github.com:acme/cms.git
 * hosts:
 *   prod.example.com:
 *     remote_user: deploy
 *     deploy_path: ~/cms
 *     labels: { stage: production }
 * tasks:
 *   notify:
 *     - run: curl -X POST https://example.com/hook
 * after:
 *   deploy: notify
 * ```
 */
export const loadYaml = (content: string, file: string, importFile: (name: string) => void) => {
  const document: unknown = YAML.parse(content);

  if (document === null || document === undefined) {
    return;
  }

  if (!isMap(document)) {
    throw new ConfigError(`${file} must contain a map at the top level.`);
  }

  const unknown = Object.keys(document).filter((key) => !TOP_LEVEL_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new ConfigError(
      `${file} has unknown top-level keys: ${unknown.join(', ')}. Allowed keys: ${TOP_LEVEL_KEYS.join(', ')}.`
    );
  }

  if (document.import !== undefined) {
    for (const name of toList(document.import, 'import')) {
      importFile(name);
    }
  }

  if (document.config !== undefined) {
    if (!isMap(document.config)) {
      throw new ConfigError('config must be a map of config options.');
    }
    for (const [key, value] of Object.entries(document.config)) {
      set(key, value);
    }
  }

  if (document.hosts !== undefined) {
    if (!isMap(document.hosts)) {
      throw new ConfigError('hosts must be a map of host aliases.');
    }
    for (const [alias, settings] of Object.entries(document.hosts)) {
      defineHost(alias, settings);
    }
  }

  if (document.tasks !== undefined) {
    if (!isMap(document.tasks)) {
      throw new ConfigError('tasks must be a map of task names.');
    }
    for (const [name, definition] of Object.entries(document.tasks)) {
      defineTask(name, definition);
    }
  }

  for (const kind of ['before', 'after', 'fail'] as const) {
    if (document[kind] !== undefined) {
      defineHooks(kind, document[kind]);
    }
  }
};
