/** Whether this TypeScript program has opted into registered contracts. */
export type IsStrict = Strapi.Registries.Settings extends { strict: true } ? true : false;

/**
 * A readonly array of `T`, such as an `as const` tuple, with strict types; `never` without them. A
 * params type lists it next to its mutable array: strict types accept readonly arrays, and the params
 * without strict types stay develop's.
 */
export type StrictReadonlyArray<T> = IsStrict extends false ? never : readonly T[];

/**
 * Whether `TName` is a wide or dynamic name, such as `string` or `` `plugin::${string}.x` ``, that a
 * registry cannot validate. Literal names, and unions of them, resolve to `false`.
 */
export type IsDynamicName<TName extends string> =
  Record<never, never> extends Record<TName, unknown> ? true : false;

/**
 * A record whose registered keys resolve to `TEntries`, and any other key to `TFallback`.
 * An index signature cannot tell a literal key from a dynamic one, so unregistered keys stay open.
 */
export type RegisteredRecord<TEntries, TFallback> = [keyof TEntries] extends [never]
  ? Record<string, TFallback>
  : TEntries & Record<string, TFallback>;

/**
 * Whether a policy or middleware reference may omit the config. Runtime passes `{}` when it does, by
 * name alone or as `{ name }`, so a config that accepts `undefined` or `{}` is optional: a config
 * whose fields are all optional counts as optional.
 *
 * Without `strictNullChecks`, `undefined` is assignable to every type, so only a config that is
 * `undefined` itself, or that accepts `{}`, is optional. A config that also accepts `undefined`,
 * such as `{ header: string } | undefined`, is then required: the program cannot tell it apart.
 */
export type IsOptionalReferenceConfig<TConfig> =
  AcceptsUndefined<TConfig> extends true
    ? true
    : [Record<never, never>] extends [TConfig]
      ? true
      : false;

/**
 * Whether `TConfig` accepts `undefined`. Without `strictNullChecks` (`null extends string`),
 * `undefined` is assignable to every type: only `undefined` itself counts.
 */
type AcceptsUndefined<TConfig> = null extends string
  ? [TConfig] extends [undefined]
    ? true
    : false
  : [undefined] extends [TConfig]
    ? true
    : false;
