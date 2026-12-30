import { engine } from '@strapi/permissions';
import type { ConditionRef } from './conditions';

type Options = Parameters<typeof engine.new>[0];

interface ConditionRegistry {
  getBound(ref: ConditionRef): unknown;
}

/**
 * What the engine reads a condition from: it calls `get` with a permission row's condition and
 * runs the handler it gives, which is the registry's `getBound`. The registry's own `get` gives the
 * definition, as it always has.
 */
export const toEngineProviders = <TProviders extends { condition: ConditionRegistry }>(
  providers: TProviders
) => ({
  ...providers,
  condition: {
    ...providers.condition,
    get: (ref: ConditionRef) => providers.condition.getBound(ref),
  },
});

export default ({ providers }: Options) => engine.new({ providers });
