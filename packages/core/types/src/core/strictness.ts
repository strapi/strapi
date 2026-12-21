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

/**
 * The result of a strict lookup that receives, for `TName`, a name with a registered contract, a type
 * argument that does not extend that contract. Its only member is the message: reading another
 * member, or assigning it to the type argument, fails with a message that names `TName`.
 */
export type TypeArgumentOnRegisteredName<TName extends string> = TName extends unknown
  ? {
      readonly [
        TMessage in `the type argument must extend the registered contract of ${TName}`
      ]: never;
    }
  : never;

/**
 * One call signature per registered name of `TContracts` (name to contract), which a lookup lists
 * before its own. With an explicit type argument, a registered name resolves to the type argument
 * when it extends the registered contract of the name, such as the contract itself, a subtype with
 * more members or `NonNullable` of a license-gated contract, and to
 * {@link TypeArgumentOnRegisteredName} otherwise. TypeScript does not infer an argument when a type
 * argument is given, so each signature fixes its name. `TPrefix` completes a relative name, e.g.
 * `plugin::i18n.` for `locales`. No name gives no signature.
 *
 * Without a type argument, `T` keeps its default, `never`, and the name parameter is `never`, so
 * the lookup's own signature applies. A generic type argument, as a helper that forwards a name
 * passes, defers the parameter, so that signature applies too. `T` is not inferred from the
 * expected type, e.g. of a cast, which would select this signature. Only the return type reads the
 * contract: reading it while the signature is chosen loops when the contract is read from the
 * module that makes the call.
 */
export type RegisteredNameSignatures<TContracts, TPrefix extends string = ''> = [
  keyof TContracts & string,
] extends [never]
  ? unknown
  : UnionToIntersection<
      {
        [TName in keyof TContracts & string]: <T = never>(
          name: [T] extends [never] ? never : TName
        ) => RegisteredNameLookup<NoInfer<T>, TContracts[TName], `${TPrefix}${TName}`>;
      }[keyof TContracts & string]
    >;

/**
 * The result of a type argument `T` on the registered name `TName`: `T` when it extends the
 * registered contract, {@link TypeArgumentOnRegisteredName} otherwise.
 *
 * A type argument of `any` extends every contract, so it is returned. This is kept on purpose:
 * GraphQL's own lookups pass `any` so that their published types stay develop's `any`.
 */
export type RegisteredNameLookup<T, TContract, TName extends string> = [T] extends [TContract]
  ? T
  : TypeArgumentOnRegisteredName<TName>;

type UnionToIntersection<TUnion> = (
  TUnion extends unknown ? (value: TUnion) => void : never
) extends (value: infer TIntersection) => void
  ? TIntersection
  : never;
