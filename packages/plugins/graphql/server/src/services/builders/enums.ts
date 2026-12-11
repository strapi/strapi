import { enumType } from 'nexus';
import { groupBy, set, uniqBy } from 'lodash';
import { errors, strings } from '@strapi/utils';

const { ApplicationError } = errors;

interface Definition {
  enum: string[];
}

/**
 * Build a Nexus enum type from a Strapi enum attribute
 *
 * Throws when a reserved word and another value get the same GraphQL name, for example `true` and
 * `TRUE`. Values that already have the same regressed name, for example `a b` and `a_b`, do not throw.
 * @param {object} definition - The definition of the enum
 * @param {string[]} definition.enum - The params of the enum
 * @param {string} name - The name of the enum
 * @return {NexusEnumTypeDef}
 */
const buildEnumTypeDefinition = (definition: Definition, name: string) => {
  const collision = Object.values(groupBy(definition.enum, strings.toGraphQLEnumName)).find(
    (values) => uniqBy(values, strings.toRegressedEnumValue).length > 1
  );

  if (collision) {
    throw new ApplicationError(
      `The values ${collision.map((value) => `"${value}"`).join(', ')} of the enum "${name}" have the same name in GraphQL: ${strings.toGraphQLEnumName(collision[0])}. Please modify your enumeration.`
    );
  }

  return enumType({
    name,
    members: definition.enum.reduce(
      (acc, value) => set(acc, strings.toGraphQLEnumName(value), value),
      {}
    ),
  });
};

export default () => ({
  buildEnumTypeDefinition,
});
