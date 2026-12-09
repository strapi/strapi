import { join, resolve } from 'node:path';
import fs from 'fs-extra';
import pluralize from 'pluralize';
import slugify from '@sindresorhus/slugify';
import { strings } from '@strapi/utils';

import validateInput from './plops/utils/validate-input';
import validateFileNameInput from './plops/utils/validate-file-name-input';
import validateAttributeInput from './plops/utils/validate-attribute-input';
import { DEFAULT_TYPES } from './plops/prompts/get-attributes-prompts';
import {
  getSectionGroups,
  listFolderChoices,
  readContentStructureFile,
  sectionKeyForKind,
  type FolderSelection,
} from './plops/utils/content-structure';

export const GENERATOR_NAMES = [
  'api',
  'controller',
  'content-type',
  'policy',
  'middleware',
  'migration',
  'service',
] as const;

export type GeneratorName = (typeof GENERATOR_NAMES)[number];

export const CONTENT_TYPE_KINDS = ['collectionType', 'singleType'] as const;

export const ATTRIBUTE_TYPES: readonly string[] = DEFAULT_TYPES;

/**
 * The answers to a generator, given as CLI flags (camelCase, as commander stores them).
 * A generator ignores the options it does not use.
 */
export interface GeneratorOptions {
  name?: string;
  api?: string;
  plugin?: string;
  kind?: string;
  singularName?: string;
  pluralName?: string;
  attributes?: string;
  bootstrapApi?: boolean;
  folder?: string;
}

/**
 * A problem with the input of a generator that the user can fix. The message names the flag and
 * is meant to be shown as is, without a stack trace.
 */
export class GeneratorError extends Error {
  readonly flag?: string;

  constructor(message: string, { flag }: { flag?: string } = {}) {
    super(message);
    this.name = 'GeneratorError';
    this.flag = flag;
  }
}

export const isGeneratorName = (value: unknown): value is GeneratorName => {
  return GENERATOR_NAMES.includes(value as GeneratorName);
};

const NAME_DESCRIPTIONS: Record<GeneratorName, string> = {
  api: 'the API name, for example "article"',
  controller: 'the controller name, for example "article"',
  'content-type': 'the display name of the content type, for example "Blog post"',
  policy: 'the policy name, for example "is-owner"',
  middleware: 'the middleware name, for example "request-logger"',
  migration: 'the migration name, for example "add-default-categories"',
  service: 'the service name, for example "article"',
};

/** Returns the trimmed value, or `undefined` for a missing or blank value. */
const clean = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();

  return trimmed === '' ? undefined : trimmed;
};

const assertValid = (result: true | string, flag: string, value: string) => {
  if (result !== true) {
    throw new GeneratorError(`Invalid ${flag} "${value}": ${result}.`, { flag });
  }
};

const kebabCase = (input: string): true | string => {
  return strings.isKebabCase(input) || 'use kebab-case, for example "blog-post"';
};

const requireName = (generator: GeneratorName, options: GeneratorOptions): string => {
  const name = clean(options.name);

  if (name === undefined) {
    throw new GeneratorError(`Missing --name: ${NAME_DESCRIPTIONS[generator]}.`, {
      flag: '--name',
    });
  }

  return name;
};

const listDirectories = (path: string): string[] => {
  if (!fs.pathExistsSync(path)) {
    return [];
  }

  return fs
    .readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
};

const resolvePlugin = (basePath: string, plugin: string): string => {
  const plugins = listDirectories(join(basePath, 'plugins'));

  if (!plugins.includes(plugin)) {
    const available =
      plugins.length > 0 ? `Plugins: ${plugins.join(', ')}` : 'src/plugins contains no plugin';

    throw new GeneratorError(
      `Invalid --plugin "${plugin}": no plugin with this name in src/plugins. ${available}.`,
      { flag: '--plugin' }
    );
  }

  return plugin;
};

type Destination =
  | { destination: 'new' }
  | { destination: 'root' }
  | { destination: 'api'; api: string }
  | { destination: 'plugin'; plugin: string };

/**
 * `--plugin` puts the file in an existing plugin. `--api` puts it in an API, which is created when
 * it does not exist. Without either, the file goes to the fallback: a new API named after the file,
 * or the root of the project.
 */
const resolveDestination = (
  options: GeneratorOptions,
  basePath: string,
  fallback: 'new' | 'root'
): Destination => {
  const api = clean(options.api);
  const plugin = clean(options.plugin);

  if (api !== undefined && plugin !== undefined) {
    throw new GeneratorError('Use either --api or --plugin, not both.', { flag: '--api' });
  }

  if (plugin !== undefined) {
    return { destination: 'plugin', plugin: resolvePlugin(basePath, plugin) };
  }

  if (api !== undefined) {
    // An API that already exists is valid whatever its name: `generate api` and the interactive
    // prompts accept names that are not kebab-case. A new API must be kebab-case.
    if (!listDirectories(join(basePath, 'api')).includes(api)) {
      assertValid(kebabCase(api), '--api', api);
    }

    return { destination: 'api', api };
  }

  return { destination: fallback };
};

interface AttributeAnswer {
  attributeName: string;
  attributeType: string;
  enum?: string;
  multiple?: boolean;
}

const ATTRIBUTES_EXAMPLE = 'title:string,status:enumeration:draft|published,cover:media:single';

/**
 * Parses `--attributes`: a comma-separated list of `name:type`. An enumeration lists its values
 * after a third colon, separated by `|`. A media attribute takes `single` or `multiple` (default).
 */
export const parseAttributes = (value: unknown): AttributeAnswer[] => {
  const input = clean(value);

  if (input === undefined) {
    return [];
  }

  const names = new Set<string>();

  return input
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .map((entry) => {
      const fail = (reason: string): never => {
        throw new GeneratorError(
          `Invalid --attributes entry "${entry}": ${reason}. Example: --attributes "${ATTRIBUTES_EXAMPLE}".`,
          { flag: '--attributes' }
        );
      };

      const [attributeName = '', attributeType = '', ...rest] = entry
        .split(':')
        .map((part) => part.trim());
      const option = rest.join(':');

      const nameCheck = validateAttributeInput(attributeName);

      if (nameCheck !== true) {
        fail(nameCheck);
      }

      if (names.has(attributeName)) {
        fail(`the attribute "${attributeName}" is listed twice`);
      }

      names.add(attributeName);

      if (attributeType === '') {
        fail('the type is missing, use name:type');
      }

      if (!ATTRIBUTE_TYPES.includes(attributeType)) {
        fail(`unknown type "${attributeType}". Types: ${ATTRIBUTE_TYPES.join(', ')}`);
      }

      if (attributeType === 'enumeration') {
        const values = option
          .split('|')
          .map((item) => item.trim())
          .filter((item) => item !== '');

        if (values.length === 0) {
          fail('an enumeration needs its values, use name:enumeration:value1|value2');
        }

        return { attributeName, attributeType, enum: values.join(',') };
      }

      if (attributeType === 'media') {
        if (option !== '' && option !== 'single' && option !== 'multiple') {
          fail(`a media attribute takes "single" or "multiple", not "${option}"`);
        }

        return { attributeName, attributeType, multiple: option !== 'single' };
      }

      if (option !== '') {
        fail(`the type "${attributeType}" takes no option`);
      }

      return { attributeName, attributeType };
    });
};

const normaliseFolderPath = (path: string) => {
  return path
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .join(' / ')
    .toLowerCase();
};

/**
 * `--folder` names an existing folder (a nested one as "Parent/Child"), or a new top-level folder.
 */
const resolveFolder = (
  value: unknown,
  { basePath, kind, destination }: { basePath: string; kind: string; destination: string }
): { folder?: FolderSelection } => {
  const folder = clean(value);

  if (folder === undefined) {
    return {};
  }

  if (destination === 'plugin') {
    throw new GeneratorError(
      'You cannot use --folder with --plugin: a plugin content type cannot be added to a folder.',
      { flag: '--folder' }
    );
  }

  const read = readContentStructureFile(basePath);

  if (read.status === 'invalid') {
    throw new GeneratorError(
      'You cannot use --folder: src/content-structure/groups.json is not a valid content-structure file.',
      { flag: '--folder' }
    );
  }

  const sectionKey = sectionKeyForKind(kind);
  const groups = read.status === 'ok' ? getSectionGroups(read.file, sectionKey) : [];

  if (groups === null) {
    throw new GeneratorError(
      `You cannot use --folder: the "${sectionKey}" section of src/content-structure/groups.json is malformed.`,
      { flag: '--folder' }
    );
  }

  const target = normaliseFolderPath(folder);
  const match = listFolderChoices(groups).find((choice) => {
    return normaliseFolderPath(choice.name) === target;
  });

  if (match) {
    return { folder: { targetGroupId: match.value } };
  }

  if (folder.includes('/')) {
    throw new GeneratorError(
      `Invalid --folder "${folder}": no folder with this path exists, and the generator creates only top-level folders.`,
      { flag: '--folder' }
    );
  }

  return { folder: { newFolderName: folder } };
};

const resolveContentTypeAnswers = (options: GeneratorOptions, basePath: string) => {
  const displayName = requireName('content-type', options);

  const singularName = clean(options.singularName) ?? slugify(displayName);
  assertValid(kebabCase(singularName), '--singular-name', singularName);

  const pluralName = clean(options.pluralName) ?? pluralize(singularName);
  assertValid(kebabCase(pluralName), '--plural-name', pluralName);

  if (singularName === pluralName) {
    throw new GeneratorError(
      `The singular and plural names are both "${singularName}". Set a different --plural-name.`,
      { flag: '--plural-name' }
    );
  }

  const kind = clean(options.kind) ?? 'collectionType';

  if (!(CONTENT_TYPE_KINDS as readonly string[]).includes(kind)) {
    throw new GeneratorError(`Invalid --kind "${kind}": use ${CONTENT_TYPE_KINDS.join(' or ')}.`, {
      flag: '--kind',
    });
  }

  const attributes = parseAttributes(options.attributes);

  const resolved = resolveDestination(options, basePath, 'new');

  // Without --api, the content type gets a new API named after it, as the interactive default
  // does. Like the prompt, it refuses a name that an API already uses: only --api adds to one.
  let destination: Record<string, string>;

  if (resolved.destination === 'plugin') {
    destination = resolved;
  } else if (resolved.destination === 'api') {
    const exists = listDirectories(join(basePath, 'api')).includes(resolved.api);

    destination = exists ? resolved : { destination: 'new', id: resolved.api };
  } else {
    if (listDirectories(join(basePath, 'api')).includes(singularName)) {
      throw new GeneratorError(
        `The API "${singularName}" already exists. To add the content type to it, use --api ${singularName}. To create a new API, use --api with another name.`,
        { flag: '--api' }
      );
    }

    destination = { destination: 'new', id: singularName };
  }

  return {
    displayName,
    singularName,
    pluralName,
    kind,
    attributes,
    bootstrapApi: options.bootstrapApi ?? true,
    ...destination,
    ...resolveFolder(options.folder, { basePath, kind, destination: destination.destination }),
  };
};

/**
 * Builds the answers of a generator from its flags, with the defaults of the interactive prompts.
 * It never prompts: a missing or invalid flag throws a `GeneratorError` that names the flag.
 *
 * @param dir The root of the Strapi project.
 */
export const resolveAnswers = (
  generator: string,
  options: GeneratorOptions,
  { dir = process.cwd() }: { dir?: string } = {}
): Record<string, unknown> => {
  if (!isGeneratorName(generator)) {
    throw new GeneratorError(
      `Unknown generator "${generator}". Generators: ${GENERATOR_NAMES.join(', ')}.`
    );
  }

  const basePath = join(resolve(dir), 'src');

  switch (generator) {
    case 'content-type':
      return resolveContentTypeAnswers(options, basePath);

    case 'migration': {
      const name = requireName(generator, options);
      assertValid(validateFileNameInput(name), '--name', name);

      return { name };
    }

    case 'api': {
      const id = requireName(generator, options);
      assertValid(validateInput(id), '--name', id);

      const plugin = clean(options.plugin);

      if (plugin === undefined) {
        return { id, isPluginApi: false };
      }

      return { id, isPluginApi: true, plugin: resolvePlugin(basePath, plugin) };
    }

    case 'middleware': {
      const name = requireName(generator, options);
      assertValid(validateInput(name), '--name', name);

      return { name, ...resolveDestination(options, basePath, 'root') };
    }

    case 'policy': {
      const id = requireName(generator, options);
      assertValid(validateInput(id), '--name', id);

      return { id, ...resolveDestination(options, basePath, 'root') };
    }

    case 'service': {
      // The service prompt has no validator. Only reject what cannot be a file name, so a name
      // the prompt accepts (for example "email_service") also works as a flag.
      const id = requireName(generator, options);
      assertValid(validateFileNameInput(id), '--name', id);

      return { id, ...resolveDestination(options, basePath, 'new') };
    }

    case 'controller':
    default: {
      const id = requireName(generator, options);
      assertValid(validateInput(id), '--name', id);

      return { id, ...resolveDestination(options, basePath, 'new') };
    }
  }
};
