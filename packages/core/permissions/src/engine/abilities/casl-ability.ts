import * as sift from 'sift';
import qs from 'qs';
import { AbilityBuilder, Ability } from '@casl/ability';
import { pick, isObject } from 'lodash';
import type { ParametrizedAction, PermissionRule } from '../../types';

export interface CustomAbilityBuilder {
  can(permission: PermissionRule): ReturnType<AbilityBuilder<Ability>['can']>;
  buildParametrizedAction: (parametrizedAction: ParametrizedAction) => string;
  build(): Ability;
}

const allowedOperations = [
  '$or',
  '$and',
  '$eq',
  '$ne',
  '$in',
  '$nin',
  '$lt',
  '$lte',
  '$gt',
  '$gte',
  '$exists',
  '$elemMatch',
] as const;

const operations = {
  ...pick(sift, allowedOperations),
  // sift's `$exists` only checks whether the key is present, so `{ price: null }` matches
  // `$exists: true`. List queries map `$exists` to SQL `$notNull` instead, so treat null and
  // undefined as absent here too, to keep single-entity checks consistent with lists.
  // sift also calls the tester for each element of an array value (numeric key, array owner);
  // skip those so `[1, null]` is judged as one present value, not as a present and an absent one.
  $exists: (
    params: boolean,
    ownerQuery: unknown,
    options: Parameters<typeof sift.createEqualsOperation>[2]
  ) =>
    sift.createEqualsOperation(
      (value: unknown, key: unknown, owner: unknown) =>
        !(Array.isArray(owner) && typeof key === 'number') && (value != null) === Boolean(params),
      ownerQuery,
      options
    ),
};

/**
 * Match an RBAC condition query against an entity in memory with sift.
 */
const conditionsMatcher = (conditions: unknown) => {
  try {
    return sift.createQueryTester(conditions, { operations });
  } catch (error) {
    if (error instanceof Error) {
      const [, operator] = error.message.match(/^Unsupported operation: (.+)$/) ?? [];

      if (operator) {
        throw new Error(
          `RBAC condition uses unsupported operator "${operator}". Conditions are matched in memory and support only: ${allowedOperations.join(
            ', '
          )}.`
        );
      }
    }

    throw error;
  }
};

const buildParametrizedAction = ({ name, params }: ParametrizedAction) => {
  return `${name}?${qs.stringify(params)}`;
};

/**
 * Casl Ability Builder.
 */
export const caslAbilityBuilder = (): CustomAbilityBuilder => {
  const { can, build, ...rest } = new AbilityBuilder(Ability);

  return {
    can(permission: PermissionRule) {
      const { action, subject, properties = {}, condition } = permission;
      const { fields } = properties;

      const caslAction = typeof action === 'string' ? action : buildParametrizedAction(action);

      return can(
        caslAction,
        subject == null ? 'all' : subject,
        fields,
        isObject(condition) ? condition : undefined
      );
    },

    buildParametrizedAction({ name, params }: ParametrizedAction) {
      return `${name}?${qs.stringify(params)}`;
    },

    build() {
      const ability = build({ conditionsMatcher });

      function decorateCan(originalCan: Ability['can']) {
        return function canWithParametrizedAction(...args: Parameters<Ability['can']>) {
          const [action, ...rest] = args;
          const caslAction = typeof action === 'string' ? action : buildParametrizedAction(action);

          // Call the original `can` method
          return originalCan.apply(ability, [caslAction, ...rest]);
        };
      }

      ability.can = decorateCan(ability.can);
      return ability;
    },

    ...rest,
  };
};
