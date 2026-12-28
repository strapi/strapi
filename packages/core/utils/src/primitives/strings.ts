import _, { kebabCase } from 'lodash';
import slugify from '@sindresorhus/slugify';

const nameToSlug = (name: string, options: slugify.Options = { separator: '-' }) =>
  slugify(name, options);

const nameToCollectionName = (name: string) => slugify(name, { separator: '_' });

const toRegressedEnumValue = (value: string) =>
  slugify(value, {
    decamelize: false,
    lowercase: false,
    separator: '_',
  });

const GRAPHQL_RESERVED_ENUM_NAMES = new Set(['true', 'false', 'null']);

/**
 * The name of an enumeration value in the GraphQL schema. GraphQL does not allow the enum value
 * names `true`, `false` and `null`, so those three are upper-cased. Every other value keeps its
 * regressed name.
 *
 * @see https://spec.graphql.org/October2021/#sec-Enum-Value
 */
const toGraphQLEnumName = (value: string) => {
  const name = toRegressedEnumValue(value);

  return GRAPHQL_RESERVED_ENUM_NAMES.has(name) ? name.toUpperCase() : name;
};

const getCommonPath = (...paths: string[]) => {
  const [segments, ...otherSegments] = paths.map((it) => _.split(it, '/'));
  return _.join(
    _.takeWhile(segments, (str, index) => otherSegments.every((it) => it[index] === str)),
    '/'
  );
};

const isEqual = (a: unknown, b: unknown) => String(a) === String(b);
const isCamelCase = (value: string) => /^[a-z][a-zA-Z0-9]+$/.test(value);
const isKebabCase = (value: string) => /^([a-z][a-z0-9]*)(-[a-z0-9]+)*$/.test(value);
const startsWithANumber = (value: string) => /^[0-9]/.test(value);

// Like lodash trim with `chars`: strips any of the characters in `joint`, not the whole string.
const jointPattern = (joint: string) => `[${joint.replace(/[\\\]^-]/g, '\\$&')}]+`;

const joinBy = (joint: string, ...args: string[]) => {
  const start = new RegExp(`^${jointPattern(joint)}`);
  const end = new RegExp(`${jointPattern(joint)}$`);

  return args.reduce((url, value, index) => {
    if (args.length === 1) return value;
    // Like lodash trim: a nullish segment becomes ''
    const path = String(value ?? '');
    if (index === 0) return path.replace(end, '');
    if (index === args.length - 1) return url + joint + path.replace(start, '');
    return url + joint + path.replace(start, '').replace(end, '');
  }, '');
};

const toKebabCase = (value: string) => kebabCase(value);

export {
  nameToSlug,
  nameToCollectionName,
  getCommonPath,
  isEqual,
  isCamelCase,
  isKebabCase,
  toKebabCase,
  toRegressedEnumValue,
  toGraphQLEnumName,
  startsWithANumber,
  joinBy,
};
