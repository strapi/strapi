import slugify from '@sindresorhus/slugify';

export const toRegressedEnumValue = (value: string | undefined) => {
  if (!value) {
    return '';
  }
  return slugify(value, {
    decamelize: false,
    lowercase: false,
    separator: '_',
  });
};

const GRAPHQL_RESERVED_ENUM_NAMES = new Set(['true', 'false', 'null']);

/**
 * Same output as `strings.toGraphQLEnumName` in `@strapi/utils`, which the GraphQL plugin uses to
 * name enumeration values. A test checks that the two stay identical.
 */
export const toGraphQLEnumName = (value: string | undefined) => {
  const name = toRegressedEnumValue(value);

  return GRAPHQL_RESERVED_ENUM_NAMES.has(name) ? name.toUpperCase() : name;
};
