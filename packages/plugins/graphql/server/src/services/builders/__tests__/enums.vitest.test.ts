import { describe, expect, it } from 'vitest';

import type { GraphQLEnumType } from 'graphql';
import { makeSchema } from 'nexus';

import createEnumBuilders from '../enums';

const { buildEnumTypeDefinition } = createEnumBuilders();

const buildEnum = (values: string[]) => {
  const schema = makeSchema({
    types: [buildEnumTypeDefinition({ enum: values }, 'StatusEnum')],
    outputs: false,
  });

  return schema.getType('StatusEnum') as GraphQLEnumType;
};

const namesOf = (graphqlEnum: GraphQLEnumType) => graphqlEnum.getValues().map(({ name }) => name);

describe('buildEnumTypeDefinition', () => {
  it.each([
    ['true', 'TRUE'],
    ['false', 'FALSE'],
    ['null', 'NULL'],
    ['_true', 'TRUE'],
  ])('names %s as %s and keeps the stored value', (value, name) => {
    const graphqlEnum = buildEnum([value]);

    expect(graphqlEnum.serialize(value)).toBe(name);
    expect(graphqlEnum.parseValue(name)).toBe(value);
  });

  it('builds an enum that has the three reserved words and another value', () => {
    expect(namesOf(buildEnum(['true', 'false', 'null', 'draft']))).toEqual([
      'TRUE',
      'FALSE',
      'NULL',
      'draft',
    ]);
  });

  it('does not rename other values', () => {
    expect(namesOf(buildEnum(['draft', 'True', 'Null', 'a a']))).toEqual([
      'draft',
      'True',
      'Null',
      'a_a',
    ]);
  });

  it.each([
    [['true', 'TRUE'], '"true", "TRUE"', 'TRUE'],
    [['FALSE', 'draft', 'false'], '"FALSE", "false"', 'FALSE'],
    [['null', 'NULL'], '"null", "NULL"', 'NULL'],
  ])('rejects %j because two values get the same name', (values, listed, name) => {
    expect(() => buildEnum(values)).toThrow(
      `The values ${listed} of the enum "StatusEnum" have the same name in GraphQL: ${name}.`
    );
  });

  it('does not reject a collision that a reserved word does not cause', () => {
    expect(namesOf(buildEnum(['a b', 'a_b', 'draft']))).toEqual(['a_b', 'draft']);
  });
});
