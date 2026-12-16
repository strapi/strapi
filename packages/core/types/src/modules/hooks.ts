/**
 * The hooks that the factories of `@strapi/utils`'s `hooks` create, copied so that `@strapi/types`
 * can describe them without depending on `@strapi/utils`.
 */

/** @internal Not a public API yet. */
export type Handler = (...args: any[]) => any;

/**
 * The context a hook passes to each handler of type `T`: the handler's first parameter. `unknown`
 * when that parameter is `any`, as for the default {@link Handler}.
 *
 * @internal Not a public API yet.
 */
export type HookContext<T extends Handler> = 0 extends 1 & Parameters<T>[0]
  ? unknown
  : Parameters<T>[0];

/**
 * The value a handler of type `T` resolves to.
 *
 * @internal Not a public API yet.
 */
export type HookResult<T extends Handler> = Awaited<ReturnType<T>>;

/**
 * The arguments `call` takes: the one context every handler of type `T` receives. Any arguments for
 * the default {@link Handler}.
 */
type HookCallArgs<T extends Handler> = 0 extends 1 & Parameters<T>[0]
  ? any[]
  : TypedHookCallArgs<T>;

/** The arguments of `call` for a typed handler: its first parameter, optional when it is. */
type TypedHookCallArgs<T extends Handler> =
  Parameters<T> extends []
    ? []
    : [] extends Parameters<T>
      ? [context?: HookContext<T>]
      : [context: HookContext<T>];

/** The arguments of a factory hook's `call`. One `unknown` context for the default handler. */
type FactoryHookCallArgs<T extends Handler> = 0 extends 1 & Parameters<T>[0]
  ? [context: unknown]
  : TypedHookCallArgs<T>;

/** {@link FactoryHookCallArgs}, with the parameter name the waterfall factory prints. */
type FactoryWaterfallCallArgs<T extends Handler> = 0 extends 1 & Parameters<T>[0]
  ? [param: unknown]
  : TypedHookCallArgs<T>;

/**
 * What a waterfall factory hook resolves to: the context when no handler is registered, else what
 * the last handler resolves to. `unknown` for the default handler.
 */
type FactoryWaterfallResult<T extends Handler> = 0 extends 1 & Parameters<T>[0]
  ? unknown
  : Awaited<HookContext<T>> | HookResult<T>;

/**
 * A list of handlers that run when the hook is called.
 *
 * @internal Not a public API yet.
 */
export interface Hook<T extends Handler = Handler> {
  getHandlers(): T[];
  register(handler: T): Hook<T>;
  delete(handler: T): Hook<T>;
  call(...args: HookCallArgs<T>): void;
}

/**
 * What `hooks.createAsyncSeriesHook()` creates: runs every handler in order with the same context.
 *
 * @internal Not a public API yet.
 */
export interface AsyncSeriesFactoryHook<T extends Handler = Handler> extends Hook<T> {
  call(...args: FactoryHookCallArgs<T>): Promise<void>;
}

/**
 * What `hooks.createAsyncSeriesWaterfallHook()` creates: runs every handler in order, passing each
 * handler's result to the next one.
 *
 * @internal Not a public API yet.
 */
export interface AsyncSeriesWaterfallFactoryHook<T extends Handler = Handler> extends Hook<T> {
  call(...args: FactoryWaterfallCallArgs<T>): Promise<FactoryWaterfallResult<T>>;
}

/**
 * What `hooks.createAsyncParallelHook()` creates: runs every handler at the same time and resolves
 * with all their results.
 *
 * @internal Not a public API yet.
 */
export interface AsyncParallelFactoryHook<T extends Handler = Handler> extends Hook<T> {
  call(...args: FactoryHookCallArgs<T>): Promise<HookResult<T>[]>;
}

/**
 * What `hooks.createAsyncBailHook()` creates: runs every handler in order and resolves with the
 * first result that is not `undefined`.
 *
 * @internal Not a public API yet.
 */
export interface AsyncBailFactoryHook<T extends Handler = Handler> extends Hook<T> {
  call(...args: FactoryHookCallArgs<T>): Promise<HookResult<T> | undefined>;
}
