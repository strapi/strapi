import { join, dirname, resolve, isAbsolute, relative, sep } from 'node:path';
import handlebars from 'handlebars';
import fs from 'fs-extra';

import { GeneratorError, isGeneratorName, resolvePrefill } from './non-interactive';
import type { GeneratorFlags } from './non-interactive';

export { GENERATOR_NAMES, GeneratorError, resolveAnswers } from './non-interactive';
export type { GeneratorName, GeneratorFlags } from './non-interactive';

type RunCLIOptions = {
  /** The generator to run. */
  generator: string;
  /** The answers given as flags. The prompts ask only for the others. */
  flags: GeneratorFlags;
  /** The root of the Strapi project. */
  dir?: string;
};

/**
 * Without options, starts the Plop CLI: the generator menu, or the prompts of the generator that
 * `process.argv` names. With options, validates the flags, prompts only for the answers they
 * leave out, then generates the files with `overwrite: false`.
 */
export async function runCLI(): Promise<void>;
export async function runCLI(options: RunCLIOptions): Promise<{ files: string[] }>;
export async function runCLI(options?: RunCLIOptions): Promise<{ files: string[] } | void> {
  if (options) {
    return promptWithFlags(options);
  }

  const { Plop, run } = await import('plop');

  Plop.prepare(
    {
      configPath: join(__dirname, 'plopfile.js'),
    },
    (env) => {
      Plop.execute(env, [], (env, argv) => {
        const options = {
          ...env,
          dest: join(process.cwd(), 'src'), // this will make the destination path to be based on the cwd when calling the wrapper
        };
        return run(options, argv, true); // Pass the third argument 'true' for passArgsBeforeDashes
      });
    }
  );
}

export type GenerateOptions = {
  dir?: string;
  plopFile?: string;
  /**
   * When `false`, the generator writes nothing if a file it adds already exists, and throws a
   * `GeneratorError` that lists those files. Defaults to `true`: existing files are replaced.
   */
  overwrite?: boolean;
};

type GeneratorFileAction = {
  type: 'add' | 'modify';
  path: string;
  templateFile?: string;
  skipIfExists?: boolean;
  data?: Record<string, any>;
  transform?: (content: string) => string;
};

// A function action can list the absolute paths of the files it writes in `files`.
type GeneratorFunctionAction = ((options: Record<string, any>) => unknown) & { files?: string[] };

type GeneratorAction = GeneratorFileAction | GeneratorFunctionAction;

/**
 * Runs the plopfile against a minimal Plop API, which exposes only the methods the plopfile uses,
 * and returns the generators and helpers it registers.
 */
const loadPlopfile = (dir: string, plopFile = 'plopfile.js') => {
  // Note: This allows loading either CommonJS or transpiled ESM plopfiles.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const plopModule = require(join(__dirname, plopFile));

  const generators: Record<string, any> = {};
  const helpers: Record<string, any> = {};

  const plopApi = {
    setGenerator(name: string, config: any) {
      generators[name] = config;
    },
    setHelper(name: string, fn: any) {
      helpers[name] = fn;
    },
    getDestBasePath() {
      return join(dir, 'src');
    },
    setWelcomeMessage() {}, // no-op
  };

  if (typeof plopModule.default === 'function') {
    plopModule.default(plopApi);
  } else {
    plopModule(plopApi);
  }

  return { generators, helpers };
};

export const generate = async <T extends Record<string, any>>(
  generatorName: string,
  answers: T,
  { dir = process.cwd(), plopFile = 'plopfile.js', overwrite = true }: GenerateOptions = {}
) => {
  const resolvedDir = resolve(dir);
  const { generators, helpers } = loadPlopfile(resolvedDir, plopFile);

  const generator = generators[generatorName];
  if (!generator) {
    throw new Error(`Generator "${generatorName}" not found`);
  }

  registerHandlebarsHelpers(helpers);
  const actions: GeneratorAction[] =
    typeof generator.actions === 'function' ? generator.actions(answers) : generator.actions || [];

  if (!overwrite) {
    await assertNoExistingFiles(actions, answers, resolvedDir);
  }

  const files = await executeActions(actions, answers, resolvedDir);

  return { success: true, files };
};

const promptWithFlags = async ({
  generator: generatorName,
  flags,
  dir = process.cwd(),
}: RunCLIOptions) => {
  if (!isGeneratorName(generatorName)) {
    throw new GeneratorError(`Unknown generator "${generatorName}".`);
  }

  const resolvedDir = resolve(dir);

  // Validate the flags before the first prompt, so a wrong flag does not waste the answers.
  const prefill = resolvePrefill(generatorName, flags, { dir: resolvedDir });

  const { generators } = loadPlopfile(resolvedDir);
  const { prompts } = generators[generatorName];
  const { default: inquirer } = await import('inquirer');

  // Inquirer skips a question whose answer it is given. The content type prompts are a function,
  // so they receive the prefill and pass it on to each of their prompts.
  const answers =
    typeof prompts === 'function'
      ? await prompts(inquirer, prefill)
      : await inquirer.prompt(prompts, { ...prefill.answers });

  const { files } = await generate(generatorName, answers, { dir: resolvedDir, overwrite: false });

  return { files };
};

const registerHandlebarsHelpers = (helpers: Record<string, any>) => {
  Object.entries(helpers).forEach(([name, fn]) => handlebars.registerHelper(name, fn));
};

// An action path is relative to `<dir>/src` and must stay inside it. An absolute path (the
// migration generator) must stay inside `dir`.
const resolveActionPath = (
  action: GeneratorFileAction,
  options: Record<string, any>,
  dir: string
) => {
  const outputPath = handlebars.compile(action.path)(options);
  const root = isAbsolute(outputPath) ? resolve(dir) : resolve(dir, 'src');
  const fullPath = resolve(root, outputPath);
  const fromRoot = relative(root, fullPath);

  // A name in the answers must not move a file out of its folder, for example "../evil".
  if (
    fromRoot === '' ||
    fromRoot === '..' ||
    fromRoot.startsWith(`..${sep}`) ||
    isAbsolute(fromRoot)
  ) {
    throw new GeneratorError(
      `Nothing was generated, because the path "${outputPath}" is outside the ${
        isAbsolute(outputPath) ? 'project' : 'src folder of the project'
      }.`
    );
  }

  return fullPath;
};

const assertNoExistingFiles = async (
  actions: GeneratorAction[],
  options: Record<string, any>,
  dir: string
) => {
  const existing: string[] = [];

  for (const action of actions) {
    if (typeof action === 'function' || action.type !== 'add' || action.skipIfExists) {
      continue;
    }

    const fullPath = resolveActionPath(action, options, dir);

    if (await fs.pathExists(fullPath)) {
      existing.push(relative(dir, fullPath));
    }
  }

  if (existing.length > 0) {
    throw new GeneratorError(
      `Nothing was generated, because these files already exist: ${existing.join(', ')}.`
    );
  }
};

// Executes generator actions: add or modify files as specified.
// Returns the absolute paths of the files it added or changed.
const executeActions = async (
  actions: GeneratorAction[],
  options: Record<string, any>,
  dir: string
) => {
  const files: string[] = [];

  for (const action of actions) {
    if (typeof action === 'function') {
      await action(options);
      files.push(...(action.files ?? []));
      continue;
    }

    const fullPath = resolveActionPath(action, options, dir);

    if (action.type === 'add' && action.skipIfExists && (await fs.pathExists(fullPath))) {
      continue;
    }

    if (action.type === 'add' && action.templateFile) {
      const templatePath = join(__dirname, action.templateFile);
      const templateContent = await fs.readFile(templatePath, 'utf8');
      const compiled = handlebars.compile(templateContent);
      const output = compiled({ ...options, ...action.data });

      await fs.ensureDir(dirname(fullPath));
      await fs.writeFile(fullPath, output);
      files.push(fullPath);
    }

    if (action.type === 'modify') {
      if (await fs.pathExists(fullPath)) {
        const content = await fs.readFile(fullPath, 'utf8');
        const modified = action.transform ? action.transform(content) : content;
        await fs.writeFile(fullPath, modified);
        files.push(fullPath);
      }
    }
  }

  return [...new Set(files)];
};
