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

/*
 * Keep this list the same as the generators that plopfile.ts registers, and as the generator
 * definitions of `strapi generate` (packages/core/strapi/src/cli/commands/generate.ts). Tests
 * check both.
 */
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
 * A generator ignores the flags it does not use.
 */
export interface GeneratorFlags {
  name?: string;
  api?: string;
  plugin?: string;
  kind?: string;
  singularName?: string;
  pluralName?: string;
  /** One `name:type[:option]` spec for each attribute. */
  attribute?: string[];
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

/**
 * Returns the trimmed value of an optional flag, or `undefined` when the flag is left out. A flag
 * given with a blank value, for example `--plugin ""`, is an error: it must not fall back to the
 * default without a word.
 */
const optionalFlag = (value: unknown, flag: string): string | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const trimmed = typeof value === 'string' ? value.trim() : '';

  if (trimmed === '') {
    throw new GeneratorError(
      `Invalid ${flag}: the value is empty. Give a value, or leave out ${flag} to use the default.`,
      { flag }
    );
  }

  return trimmed;
};

const assertValid = (result: true | string, flag: string, value: string) => {
  if (result !== true) {
    throw new GeneratorError(`Invalid ${flag} "${value}": ${result}.`, { flag });
  }
};

const kebabCase = (input: string): true | string => {
  return strings.isKebabCase(input) || 'use kebab-case, for example "blog-post"';
};

const requireName = (generator: GeneratorName, flags: GeneratorFlags): string => {
  const name = typeof flags.name === 'string' ? flags.name.trim() : '';

  if (name === '') {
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
 * it does not exist. Without either, the result is `undefined`, and the caller uses its fallback.
 */
const resolveDestinationFlags = (
  flags: GeneratorFlags,
  basePath: string
): Exclude<Destination, { destination: 'new' | 'root' }> | undefined => {
  const api = optionalFlag(flags.api, '--api');
  const plugin = optionalFlag(flags.plugin, '--plugin');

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

  return undefined;
};

interface AttributeAnswer {
  attributeName: string;
  attributeType: string;
  enum?: string;
  multiple?: boolean;
}

const ATTRIBUTE_EXAMPLE =
  '--attribute title:string --attribute status:enumeration:draft,published --attribute cover:media:single';

// These names would change the prototype of the attributes object, not add an attribute.
const RESERVED_ATTRIBUTE_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

/** Splits a spec on its first two colons only: `name:type:option`. */
const splitAttributeSpec = (spec: string): [string, string, string | undefined] => {
  const first = spec.indexOf(':');

  if (first === -1) {
    return [spec.trim(), '', undefined];
  }

  const second = spec.indexOf(':', first + 1);
  const name = spec.slice(0, first).trim();

  if (second === -1) {
    return [name, spec.slice(first + 1).trim(), undefined];
  }

  return [name, spec.slice(first + 1, second).trim(), spec.slice(second + 1).trim()];
};

/**
 * Parses the `--attribute` flags: one `name:type` spec for each attribute. An enumeration lists
 * its values after a third colon, separated by commas. A media attribute takes `single` or
 * `multiple` (default) after a third colon.
 */
/** The rule that Strapi applies to normalised enumeration values when it starts (GraphQL names). */
const ENUM_VALUE_REGEX = /^[_A-Za-z][_0-9A-Za-z]*$/;

export const parseAttributes = (specs: string[] | undefined): AttributeAnswer[] => {
  if (specs === undefined) {
    return [];
  }

  const names = new Set<string>();

  return specs.map((spec) => {
    const fail = (reason: string): never => {
      throw new GeneratorError(
        `Invalid --attribute "${spec}": ${reason}. Example: ${ATTRIBUTE_EXAMPLE}.`,
        { flag: '--attribute' }
      );
    };

    if (typeof spec !== 'string' || spec.trim() === '') {
      return fail('the value is empty, use name:type');
    }

    const [attributeName, attributeType, option] = splitAttributeSpec(spec);

    const nameCheck = validateAttributeInput(attributeName);

    if (nameCheck !== true) {
      fail(nameCheck);
    }

    if (attributeName.includes('|')) {
      fail('the name cannot contain "|"');
    }

    if (RESERVED_ATTRIBUTE_NAMES.has(attributeName)) {
      fail(`"${attributeName}" is a reserved name`);
    }

    if (names.has(attributeName)) {
      fail(`the attribute "${attributeName}" is given twice`);
    }

    names.add(attributeName);

    if (attributeType === '') {
      fail('the type is missing, use name:type');
    }

    if (!ATTRIBUTE_TYPES.includes(attributeType)) {
      fail(`unknown type "${attributeType}". Types: ${ATTRIBUTE_TYPES.join(', ')}`);
    }

    if (attributeType === 'enumeration') {
      const values = (option ?? '').split(',').map((item) => item.trim());

      if (option === undefined || option === '') {
        fail('an enumeration needs its values, use name:enumeration:value1,value2');
      }

      if (values.some((item) => item === '')) {
        fail('an enumeration value is empty');
      }

      const withPipe = values.find((item) => item.includes('|'));

      if (withPipe !== undefined) {
        fail(`the value "${withPipe}" contains "|". Separate the values with commas`);
      }

      // Strapi checks the same rules when it starts, so a value it rejects stops the app.
      const regressed = values.map((item) => strings.toRegressedEnumValue(item));

      const invalid = values.find((item, index) => !ENUM_VALUE_REGEX.test(regressed[index]));

      if (invalid !== undefined) {
        fail(
          `the value "${invalid}" must start with a letter or "_", and contain letters, digits, spaces or "_"`
        );
      }

      const collision = regressed.find((item, index) => regressed.indexOf(item) !== index);

      if (collision !== undefined) {
        const colliding = values.filter((_item, index) => regressed[index] === collision);

        fail(
          `the values ${colliding.map((item) => `"${item}"`).join(' and ')} are the same once normalised to "${collision}"`
        );
      }

      return { attributeName, attributeType, enum: values.join(',') };
    }

    if (attributeType === 'media') {
      if (option !== undefined && option !== 'single' && option !== 'multiple') {
        fail(`a media attribute takes "single" or "multiple", not "${option}"`);
      }

      return { attributeName, attributeType, multiple: option !== 'single' };
    }

    if (option !== undefined) {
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

type ContentStructureGroups = NonNullable<ReturnType<typeof getSectionGroups>>;

/** Reads the folders of a section, and fails when the content-structure file cannot be used. */
const readFolderGroups = (basePath: string, kind: string): ContentStructureGroups => {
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

  return groups;
};

const assertFolderDestination = (destination: string | undefined) => {
  if (destination === 'plugin') {
    throw new GeneratorError(
      'You cannot use --folder with --plugin: a plugin content type cannot be added to a folder.',
      { flag: '--folder' }
    );
  }
};

/**
 * `--folder` names an existing folder (a nested one as "Parent/Child"), or a new top-level folder.
 */
export const resolveFolder = (
  folder: string,
  { basePath, kind, destination }: { basePath: string; kind: string; destination?: string }
): FolderSelection => {
  assertFolderDestination(destination);

  const groups = readFolderGroups(basePath, kind);
  const target = normaliseFolderPath(folder);
  const match = listFolderChoices(groups).find((choice) => {
    return normaliseFolderPath(choice.name) === target;
  });

  if (match) {
    return { targetGroupId: match.value };
  }

  if (folder.includes('/')) {
    throw new GeneratorError(
      `Invalid --folder "${folder}": no folder with this path exists, and the generator creates only top-level folders.`,
      { flag: '--folder' }
    );
  }

  return { newFolderName: folder };
};

const resolveKind = (flags: GeneratorFlags): string | undefined => {
  const kind = optionalFlag(flags.kind, '--kind');

  if (kind !== undefined && !(CONTENT_TYPE_KINDS as readonly string[]).includes(kind)) {
    throw new GeneratorError(`Invalid --kind "${kind}": use ${CONTENT_TYPE_KINDS.join(' or ')}.`, {
      flag: '--kind',
    });
  }

  return kind;
};

const assertDifferentNames = (singularName?: unknown, pluralName?: unknown) => {
  if (singularName !== undefined && singularName === pluralName) {
    throw new GeneratorError(
      `The singular and plural names are both "${singularName}". Set a different --plural-name.`,
      { flag: '--plural-name' }
    );
  }
};

/**
 * The destination of a content type. `--api` with an API that does not exist creates that API,
 * as the "new API" prompt does.
 */
const contentTypeDestination = (
  resolved: NonNullable<ReturnType<typeof resolveDestinationFlags>>,
  basePath: string
): Record<string, string> => {
  if (resolved.destination === 'api') {
    const exists = listDirectories(join(basePath, 'api')).includes(resolved.api);

    return exists ? resolved : { destination: 'new', id: resolved.api };
  }

  return resolved;
};

const resolveContentTypeAnswers = (flags: GeneratorFlags, basePath: string) => {
  const displayName = requireName('content-type', flags);

  const singularName = optionalFlag(flags.singularName, '--singular-name') ?? slugify(displayName);
  assertValid(kebabCase(singularName), '--singular-name', singularName);

  const pluralName = optionalFlag(flags.pluralName, '--plural-name') ?? pluralize(singularName);
  assertValid(kebabCase(pluralName), '--plural-name', pluralName);
  assertDifferentNames(singularName, pluralName);

  const kind = resolveKind(flags) ?? 'collectionType';
  const attributes = parseAttributes(flags.attribute);
  const resolved = resolveDestinationFlags(flags, basePath);

  // Without --api, the content type gets a new API named after it, as the interactive default
  // does. Like the prompt, it refuses a name that an API already uses: only --api adds to one.
  let destination: Record<string, string>;

  if (resolved !== undefined) {
    destination = contentTypeDestination(resolved, basePath);
  } else {
    if (listDirectories(join(basePath, 'api')).includes(singularName)) {
      throw new GeneratorError(
        `The API "${singularName}" already exists. To add the content type to it, use --api ${singularName}. To create a new API, use --api with another name.`,
        { flag: '--api' }
      );
    }

    destination = { destination: 'new', id: singularName };
  }

  const folder = optionalFlag(flags.folder, '--folder');

  return {
    displayName,
    singularName,
    pluralName,
    kind,
    attributes,
    bootstrapApi: flags.bootstrapApi ?? true,
    ...destination,
    ...(folder === undefined
      ? {}
      : {
          folder: resolveFolder(folder, {
            basePath,
            kind,
            destination: destination.destination,
          }),
        }),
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
  flags: GeneratorFlags,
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
      return resolveContentTypeAnswers(flags, basePath);

    case 'migration': {
      const name = requireName(generator, flags);
      assertValid(validateFileNameInput(name), '--name', name);

      return { name };
    }

    case 'api': {
      const id = requireName(generator, flags);
      assertValid(validateInput(id), '--name', id);

      const plugin = optionalFlag(flags.plugin, '--plugin');

      if (plugin === undefined) {
        return { id, isPluginApi: false };
      }

      return { id, isPluginApi: true, plugin: resolvePlugin(basePath, plugin) };
    }

    case 'middleware': {
      const name = requireName(generator, flags);
      assertValid(validateInput(name), '--name', name);

      return { name, ...(resolveDestinationFlags(flags, basePath) ?? { destination: 'root' }) };
    }

    case 'policy': {
      const id = requireName(generator, flags);
      assertValid(validateInput(id), '--name', id);

      return { id, ...(resolveDestinationFlags(flags, basePath) ?? { destination: 'root' }) };
    }

    case 'service': {
      // The service prompt has no validator. Only reject what cannot be a file name, so a name
      // the prompt accepts (for example "email_service") also works as a flag.
      const id = requireName(generator, flags);
      assertValid(validateFileNameInput(id), '--name', id);

      return { id, ...(resolveDestinationFlags(flags, basePath) ?? { destination: 'new' }) };
    }

    case 'controller':
    default: {
      const id = requireName(generator, flags);
      assertValid(validateInput(id), '--name', id);

      return { id, ...(resolveDestinationFlags(flags, basePath) ?? { destination: 'new' }) };
    }
  }
};

/**
 * The answers that the flags give before the prompts run, for `--interactive` with flags. The
 * prompts skip a question whose answer is in `answers`.
 */
export interface Prefill {
  answers: Record<string, unknown>;
  /** The `--folder` flag. The content type prompts resolve it once the kind is known. */
  folder?: (context: { kind: string; destination?: string }) => FolderSelection;
}

const NAME_ANSWER: Record<GeneratorName, string> = {
  api: 'id',
  controller: 'id',
  'content-type': 'displayName',
  policy: 'id',
  middleware: 'name',
  migration: 'name',
  service: 'id',
};

const NAME_VALIDATORS: Record<GeneratorName, ((input: string) => true | string) | undefined> = {
  api: validateInput,
  controller: validateInput,
  'content-type': undefined,
  policy: validateInput,
  middleware: validateInput,
  migration: validateFileNameInput,
  service: validateFileNameInput,
};

const resolveContentTypePrefill = (flags: GeneratorFlags, basePath: string): Prefill => {
  const answers: Record<string, unknown> = {};

  const displayName = optionalFlag(flags.name, '--name');

  const givenSingularName = optionalFlag(flags.singularName, '--singular-name');
  if (givenSingularName !== undefined) {
    assertValid(kebabCase(givenSingularName), '--singular-name', givenSingularName);
  }

  const givenPluralName = optionalFlag(flags.pluralName, '--plural-name');
  if (givenPluralName !== undefined) {
    assertValid(kebabCase(givenPluralName), '--plural-name', givenPluralName);
  }

  // As in flag mode, the singular and plural names come from --name when they are not given. A
  // name worked out from --name is used only when it is valid: otherwise its prompt asks for it.
  const derivedSingularName = displayName === undefined ? undefined : slugify(displayName);
  const singularName =
    givenSingularName ??
    (derivedSingularName !== undefined && kebabCase(derivedSingularName) === true
      ? derivedSingularName
      : undefined);
  if (singularName !== undefined) {
    answers.singularName = singularName;
  }

  // A given --plural-name must differ from the singular name, given or worked out from --name.
  if (givenPluralName !== undefined) {
    assertDifferentNames(singularName, givenPluralName);
  }

  const derivedPluralName =
    displayName === undefined || singularName === undefined ? undefined : pluralize(singularName);
  const pluralName =
    givenPluralName ??
    (derivedPluralName !== undefined &&
    kebabCase(derivedPluralName) === true &&
    derivedPluralName !== singularName
      ? derivedPluralName
      : undefined);
  if (pluralName !== undefined) {
    answers.pluralName = pluralName;
  }

  const kind = resolveKind(flags);
  if (kind !== undefined) {
    answers.kind = kind;
  }

  if (flags.attribute !== undefined) {
    answers.attributes = parseAttributes(flags.attribute);
  }

  if (flags.bootstrapApi !== undefined) {
    answers.bootstrapApi = flags.bootstrapApi;
  }

  const resolved = resolveDestinationFlags(flags, basePath);
  if (resolved !== undefined) {
    Object.assign(answers, contentTypeDestination(resolved, basePath));
  }

  const folder = optionalFlag(flags.folder, '--folder');

  if (folder === undefined) {
    return { answers };
  }

  // Check now what does not depend on the answers to the prompts.
  assertFolderDestination(answers.destination as string | undefined);

  if (kind !== undefined) {
    const selection = resolveFolder(folder, { basePath, kind });

    return {
      answers,
      folder({ destination }) {
        assertFolderDestination(destination);

        return selection;
      },
    };
  }

  // The section to read depends on the kind, which a prompt gives later. Check the file only.
  if (readContentStructureFile(basePath).status === 'invalid') {
    readFolderGroups(basePath, 'collectionType');
  }

  return {
    answers,
    folder: (context) => resolveFolder(folder, { basePath, ...context }),
  };
};

/**
 * Like `resolveAnswers`, but every flag is optional: it validates the flags that are given and
 * returns their answers, so the prompts ask only for the others.
 */
export const resolvePrefill = (
  generator: GeneratorName,
  flags: GeneratorFlags,
  { dir = process.cwd() }: { dir?: string } = {}
): Prefill => {
  const basePath = join(resolve(dir), 'src');
  let prefill: Prefill;

  if (generator === 'content-type') {
    prefill = resolveContentTypePrefill(flags, basePath);
  } else if (generator === 'api') {
    const plugin = optionalFlag(flags.plugin, '--plugin');

    prefill = {
      answers:
        plugin === undefined ? {} : { isPluginApi: true, plugin: resolvePlugin(basePath, plugin) },
    };
  } else if (generator === 'migration') {
    prefill = { answers: {} };
  } else {
    prefill = { answers: { ...resolveDestinationFlags(flags, basePath) } };
  }

  const name = optionalFlag(flags.name, '--name');

  if (name !== undefined) {
    const validator = NAME_VALIDATORS[generator];

    if (validator) {
      assertValid(validator(name), '--name', name);
    }

    prefill.answers[NAME_ANSWER[generator]] = name;
  }

  return prefill;
};
