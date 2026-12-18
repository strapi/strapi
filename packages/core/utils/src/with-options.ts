const WITH_OPTIONS = Symbol.for('strapi.registry.withOptions');

/**
 * Marks a registry sanitizer or validator as one that takes the request options (`{ auth, action }`)
 * as its second argument. Others get the schema alone, which is all a function written before the
 * options existed (a curried `(schema, data) => ...` included) can be called with. The registries'
 * `add(path, fn, { withOptions: true })` does this.
 */
export const withOptions = <TFn extends (...args: any[]) => any>(fn: TFn): TFn => {
  const marked = ((...args: Parameters<TFn>) => fn(...args)) as TFn;

  Object.defineProperty(marked, WITH_OPTIONS, { value: true });

  return marked;
};

/** Whether a registered function was marked with {@link withOptions} */
export const acceptsOptions = (fn: unknown): boolean =>
  typeof fn === 'function' && (fn as unknown as Record<symbol, unknown>)[WITH_OPTIONS] === true;
