import { join, dirname, resolve, isAbsolute, relative } from 'node:path';
import handlebars from 'handlebars';
import fs from 'fs-extra';

import { GeneratorError } from './non-interactive';

export {
  GENERATOR_NAMES,
  CONTENT_TYPE_KINDS,
  ATTRIBUTE_TYPES,
  GeneratorError,
  isGeneratorName,
  parseAttributes,
  resolveAnswers,
} from './non-interactive';
export type { GeneratorName, GeneratorOptions } from './non-interactive';

// Starts the Plop CLI programmatically
export const runCLI = async () => {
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
};

type GenerateOptions = {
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

export const generate = async <T extends Record<string, any>>(
  generatorName: string,
  options: T,
  { dir = process.cwd(), plopFile = 'plopfile.js', overwrite = true }: GenerateOptions = {}
) => {
  const resolvedDir = resolve(dir);

  // Resolve the absolute path to the plopfile (generator definitions)
  const plopfilePath = join(__dirname, plopFile);
  // Dynamically require the plopfile module.
  // Note: This allows loading either CommonJS or transpiled ESM plopfiles.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const plopModule = require(plopfilePath);

  // Internal objects to store registered generators and helpers.
  // These will be populated by the plopfile when it is executed.
  const generators: Record<string, any> = {};
  const helpers: Record<string, any> = {};

  // Minimal mock Plop API implementation, exposing only the methods needed by our plopfile.
  // This allows the plopfile to register generators and helpers as it would in a real Plop environment.
  const plopApi = {
    setGenerator(name: string, config: any) {
      generators[name] = config;
    },
    setHelper(name: string, fn: any) {
      helpers[name] = fn;
    },
    getDestBasePath() {
      return join(resolvedDir, 'src');
    },
    setWelcomeMessage() {}, // no-op
  };

  // Execute the plopfile, passing in our API.
  // This will populate the `generators` and `helpers` objects.
  // Support both CommonJS and ESM default exports.
  if (typeof plopModule.default === 'function') {
    plopModule.default(plopApi);
  } else {
    plopModule(plopApi);
  }

  const generator = generators[generatorName];
  if (!generator) {
    throw new Error(`Generator "${generatorName}" not found`);
  }

  registerHandlebarsHelpers(helpers);
  const actions: GeneratorAction[] =
    typeof generator.actions === 'function' ? generator.actions(options) : generator.actions || [];

  if (!overwrite) {
    await assertNoExistingFiles(actions, options, resolvedDir);
  }

  const files = await executeActions(actions, options, resolvedDir);

  return { success: true, files };
};

const registerHandlebarsHelpers = (helpers: Record<string, any>) => {
  Object.entries(helpers).forEach(([name, fn]) => handlebars.registerHelper(name, fn));
};

// An action path is relative to `<dir>/src`, unless it is absolute (the migration generator).
const resolveActionPath = (
  action: GeneratorFileAction,
  options: Record<string, any>,
  dir: string
) => {
  const outputPath = handlebars.compile(action.path)(options);

  return isAbsolute(outputPath) ? outputPath : join(dir, 'src', outputPath);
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
