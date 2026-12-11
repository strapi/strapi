import * as sift from 'sift';
import qs from 'qs';
import { AbilityBuilder, Ability } from '@casl/ability';
import { pick, isObject } from 'lodash';
import type { ParametrizedAction, PermissionRule } from '../../types';

export interface CaslAbilityOptions {
  /** The action that stands for every action. CASL's own is `manage` */
  anyAction?: string;
  /** The subject type that stands for every subject, and what a rule without a subject gets. CASL's own is `all` */
  anySubjectType?: string;
}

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

type SiftOptions = Parameters<typeof sift.createEqualsOperation>[2];
type SiftKey = Parameters<sift.EqualsOperation<unknown>['next']>[1];

/**
 * Read a `$exists` flag the way list queries read `$notNull` (`toNullOperand` in
 * @strapi/database `query/helpers/where.ts`, which this package cannot import), so single-entity
 * checks and lists agree on what the flag means. Returns `undefined` for the values it rejects.
 */
const toExistsFlag = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (value === null || value === undefined) return false;
  if (value === 1) return true;
  if (value === 0) return false;

  if (typeof value === 'string') {
    const lowerCased = value.toLowerCase();

    if (['true', 't', '1'].includes(lowerCased)) return true;
    if (['false', 'f', '0'].includes(lowerCased)) return false;
  }

  return undefined;
};

/**
 * `$exists` as list queries judge it: they map it to SQL `$notNull` (see the admin's
 * permissions-manager query builders), while sift's own `$exists` only checks whether the key
 * is present. So:
 * - null and undefined count as absent: `{ price: null }` does not match `$exists: true`;
 * - a field's array value is judged as a whole: `[1, null]` and `[]` are present (sift would
 *   otherwise also test each element), except inside `$elemMatch`, which judges each element by
 *   whether its index is present, so a null element is present there. This matches the list for a JSON field only. The list LEFT JOINs a relation, component or
 *   media collection, so there an empty one is absent and `{ items: { $exists: true } }` still
 *   disagrees, as it did before;
 * - a nested path through a relation, component or media collection (`items.price` with
 *   `items: []`) counts as absent, like the NULL row the list's LEFT JOIN gives for an empty one;
 * - the flag is read like `$notNull` reads it (`'false'` is false). An invalid flag never
 *   matches. Throwing would fail the whole rule, which holds every condition of the permission,
 *   so its valid sibling conditions would stop granting too. The list rejects the query instead.
 */
class ExistsOperation extends sift.EqualsOperation<unknown> {
  // Set in the constructor, not in `init()`: `init()` runs inside the base constructor, before
  // this class's field definitions, which would reset it.
  private readonly flag: boolean | undefined;

  constructor(params: unknown, ownerQuery: unknown, options: SiftOptions) {
    super(params, ownerQuery, options);
    this.flag = toExistsFlag(params);
  }

  next(value: unknown, key: SiftKey, owner: unknown, root?: boolean) {
    if (this.flag === undefined) return;

    let judged = value;

    if (Array.isArray(owner)) {
      // One element of a field's array value: the whole array is judged in a later call.
      if (typeof key === 'number' && !root) return;

      // `$elemMatch` calls with a numeric key and root = true. Judge the element by whether its
      // index is present, as sift does, so a null element is present, as on `develop`.
      if (typeof key === 'number') {
        if (Object.prototype.hasOwnProperty.call(owner, key) === this.flag) {
          this.done = true;
          this.keep = true;
        }

        return;
      }

      // `items.price` read off the collection itself, after its elements were walked.
      const readOffCollection = typeof key === 'string' && Number.isNaN(Number(key));

      if (readOffCollection && owner.length > 0) return;

      // Empty collection: the nested field is absent, like the NULL row of the SQL LEFT JOIN.
      if (readOffCollection) judged = undefined;

      // A numeric-string key (`tags.0`) is a real index lookup and falls through.
    }

    if ((judged != null) === this.flag) {
      this.done = true;
      this.keep = true;
    }
  }
}

const operations = {
  ...pick(sift, allowedOperations),
  $exists: (params: unknown, ownerQuery: unknown, options: SiftOptions) =>
    new ExistsOperation(params, ownerQuery, options),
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
 *
 * By default `manage` is every action and `all` every subject, as in CASL. A caller whose actions
 * or subjects may be called `manage` or `all` passes names that cannot be theirs, so the two are
 * ordinary names for it.
 */
export const caslAbilityBuilder = (options: CaslAbilityOptions = {}): CustomAbilityBuilder => {
  const { can, build, ...rest } = new AbilityBuilder(Ability);
  const { anyAction, anySubjectType = 'all' } = options;

  return {
    can(permission: PermissionRule) {
      const { action, subject, properties = {}, condition } = permission;
      const { fields } = properties;

      const caslAction = typeof action === 'string' ? action : buildParametrizedAction(action);

      return can(
        caslAction,
        subject == null ? anySubjectType : subject,
        fields,
        isObject(condition) ? condition : undefined
      );
    },

    buildParametrizedAction({ name, params }: ParametrizedAction) {
      return `${name}?${qs.stringify(params)}`;
    },

    build() {
      const ability = build({ conditionsMatcher, anyAction, anySubjectType });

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
