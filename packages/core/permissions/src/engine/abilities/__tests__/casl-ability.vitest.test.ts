import { subject } from '@casl/ability';
import { describe, expect, test } from 'vitest';

import { caslAbilityBuilder } from '../casl-ability';

const buildAbility = (condition: Record<string, unknown>) => {
  const builder = caslAbilityBuilder();
  builder.can({ action: 'read', subject: 'article', condition });
  return builder.build();
};

describe('caslAbilityBuilder | RBAC condition semantics (sift 16)', () => {
  test('$gte: null and $lte: null do not match null, missing, or array fields', () => {
    const lteAbility = buildAbility({ price: { $lte: null } });
    const gteAbility = buildAbility({ price: { $gte: null } });

    expect(lteAbility.can('read', subject('article', { price: null }))).toBe(false);
    expect(lteAbility.can('read', subject('article', {}))).toBe(false);
    expect(gteAbility.can('read', subject('article', { price: null }))).toBe(false);
    expect(gteAbility.can('read', subject('article', {}))).toBe(false);
    expect(gteAbility.can('read', subject('article', { price: [1, 2] }))).toBe(false);
  });

  test('$in with null/undefined and $nin with undefined do not grant access', () => {
    const inNullAbility = buildAbility({ price: { $in: null } });
    expect(() => inNullAbility.can('read', subject('article', { price: null }))).toThrow(TypeError);

    const inUndefinedAbility = buildAbility({ price: { $in: undefined } });
    expect(() => inUndefinedAbility.can('read', subject('article', {}))).toThrow(TypeError);

    const ninUndefinedAbility = buildAbility({ price: { $nin: undefined } });
    expect(() => ninUndefinedAbility.can('read', subject('article', { price: 10 }))).toThrow(
      TypeError
    );
  });

  test('$nin and $ne: null on a nested field do not match an empty relation', () => {
    const ninAbility = buildAbility({ 'r.id': { $nin: [5] } });
    const neAbility = buildAbility({ 'r.id': { $ne: null } });

    expect(ninAbility.can('read', subject('article', { r: [] }))).toBe(false);
    expect(neAbility.can('read', subject('article', { r: [] }))).toBe(false);
  });
});
