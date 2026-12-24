import { isPlainObject } from 'lodash';
import { providerFactory } from '@strapi/utils';
import type { Modules } from '@strapi/types';

import { applyCondition, freezeConditionDefinition } from '../conditions';
import type { BoundCondition, ConditionRef, ContentApiConditionDefinition } from '../conditions';

type LegacyCondition = Modules.ContentAPI.Condition;

const CONTENT_API_FIELDS = ['stamp', 'lockedFields', 'subjects', 'params'];

const isContentApiDefinition = (
  definition: ContentApiConditionDefinition | LegacyCondition
): definition is ContentApiConditionDefinition =>
  (definition as { query?: unknown }).query !== undefined;

/**
 * The Content API conditions registry, keyed by condition name.
 *
 * `get(name)`, `values()` and the rest of the provider behave as they always have: `get` gives the
 * registered definition. A definition of the shape `{ name, ...anything }` registers as it did
 * before (it is stored as given, since nothing about it is known). It has no `query`, so it grants
 * nothing on the Content API: `getBound` gives undefined for it, as the checker drops it. Registering
 * one logs a warning naming it, since a permission that uses it would otherwise grant nothing
 * without a trace.
 *
 * A definition with a `query` is the Content API's own shape. It is validated, and a validated,
 * frozen copy is stored, so nobody can change a registered condition afterwards.
 *
 * `getBound` is what the permission engine and the checker use. Permission rows name a condition
 * with the params it binds (`{ name, params }`), so it takes that ref and gives a handler bound to
 * those params, which the engine calls once per row with `{ user, permission }`. The handler is
 * `applyCondition`: false for a caller the condition denies, for a definition whose `stamp` or
 * `lockedFields` gives the wrong shape, so a malformed condition never keeps its filter while its
 * locks are dropped, and for one whose functions throw (logged once per name): a buggy condition
 * denies its row, it never fails the ability build. A name nobody registered gives undefined, which
 * the engine skips: a row whose every condition is skipped or false gets no rule.
 */
export default (options = {}) => {
  const provider = providerFactory<ContentApiConditionDefinition | LegacyCondition>(options);

  const getBound = (ref: ConditionRef): BoundCondition | undefined => {
    const { name, params } =
      typeof ref === 'string' ? { name: ref, params: undefined } : (ref ?? {});
    const registered = typeof name === 'string' ? provider.get(name) : undefined;

    if (registered === undefined) {
      return undefined;
    }

    const bound = isPlainObject(params) ? { ...params } : {};

    // A condition of the former shape has no `query` to evaluate. The checker drops it, so the
    // ability does too: binding its own handler would grant rows the checker never evaluated.
    if (!isContentApiDefinition(registered)) {
      return undefined;
    }

    const definition = registered;

    return {
      name: definition.name,
      definition,
      params: bound,
      handler({ user = null, permission }) {
        const uid = permission?.subject;

        if (typeof uid !== 'string') {
          return false;
        }

        // Through `applyCondition`, as the checker reads the same condition, so a definition whose
        // `stamp` or `lockedFields` is malformed is false here too. Reading `query` alone would keep
        // the filter of such a condition while the checker drops its locks and stamp.
        const applied = applyCondition(
          { definition, params: bound },
          { user, uid, now: new Date() }
        );

        if (applied === false) {
          return false;
        }

        // An empty filter restricts nothing: the engine then registers the rule without a condition
        return Object.keys(applied.filter).length === 0 ? true : applied.filter;
      },
    };
  };

  return {
    ...provider,

    async register(definition: ContentApiConditionDefinition | LegacyCondition) {
      if (strapi.isLoaded) {
        throw new Error(
          `You can't register new conditions after Strapi has loaded. Register conditions in a register or bootstrap function.`
        );
      }

      // Without a `query` it is not the Content API's shape: only the name is required
      if (!isContentApiDefinition(definition)) {
        const { name } = definition as { name?: unknown };

        if (typeof name !== 'string' || name === '') {
          throw new Error('A Content API condition needs a name');
        }

        // These only mean something next to a `query`: without one the definition would look like
        // a Content API condition and be ignored
        const stray = CONTENT_API_FIELDS.filter(
          (field) => (definition as Record<string, unknown>)[field] !== undefined
        );

        if (stray.length > 0) {
          throw new Error(
            `Condition "${definition.name}": ${stray.join(', ')} can only be declared with a query`
          );
        }

        strapi.log.warn(
          `Condition "${definition.name}" has no \`query\`, so permissions that use it grant nothing on the Content API. Give it a \`query\` to use it there.`
        );

        return provider.register(definition.name, definition);
      }

      const frozen = freezeConditionDefinition(definition);

      return provider.register(frozen.name, frozen);
    },

    getBound,
  } satisfies Modules.ContentAPI.ConditionProvider;
};
