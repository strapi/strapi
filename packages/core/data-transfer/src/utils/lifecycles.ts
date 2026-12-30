import type { Core } from '@strapi/types';

type Lifecycles = Core.Strapi['db']['lifecycles'];

const holders = new WeakMap<Lifecycles, number>();

/**
 * Turns the database lifecycles of `strapi` off until every holder has released them.
 *
 * `strapi.db.lifecycles.disable()` / `enable()` is a single process-wide switch, so with two
 * transfers open (or a transfer socket and its provider) the first one to finish turned the
 * lifecycles back on for the other. Each call here takes one hold and returns its release: the
 * lifecycles are disabled by the first hold and enabled again only when the last one is released.
 * Releasing twice is a no-op, so a provider closed twice cannot release a hold it does not own.
 */
export const disableLifecycles = (strapi: Core.Strapi): (() => void) => {
  const { lifecycles } = strapi.db;
  const count = holders.get(lifecycles) ?? 0;

  if (count === 0) {
    lifecycles.disable();
  }

  holders.set(lifecycles, count + 1);

  let released = false;

  return () => {
    if (released) {
      return;
    }

    released = true;

    const remaining = (holders.get(lifecycles) ?? 1) - 1;

    if (remaining > 0) {
      holders.set(lifecycles, remaining);
      return;
    }

    holders.delete(lifecycles);
    lifecycles.enable();
  };
};

/** Whether any transfer still holds the lifecycles of `strapi` disabled. */
export const areLifecyclesHeld = (strapi: Core.Strapi): boolean =>
  (holders.get(strapi.db.lifecycles) ?? 0) > 0;
