/**
 * The contract of an upload provider, as an application or a package writes it.
 *
 * The upload plugin `require`s the configured provider module, calls its `init` with the
 * `providerOptions` of the upload config, and checks the result: it throws without `delete`, or
 * without both `upload` and `uploadStream`. It then wraps each member of the result that is a
 * function, contract or not, in an async function whose second argument defaults to the method's
 * `actionOptions` entry, and ignores the other members, so `strapi.plugin('upload').provider` is
 * not the object `init` returns. `replace` and `replaceStream` take that entry as their third
 * argument instead. Arguments after the options are forwarded as is. The plugin also sets the
 * module's `name` on it.
 *
 * The members use method syntax, so their parameters are checked bivariantly: a provider can
 * declare its own, narrower file and options types, as the published providers do.
 */

/** A value or a promise of it: the upload plugin awaits what a provider method returns. */
type Awaitable<T> = T | Promise<T>;

/**
 * A file as a provider receives it: a file being uploaded, a stored file, or one of its `formats`,
 * reduced to the fields providers read and set. A provider reports an upload by setting `url`, and
 * can set `previewUrl` and `provider_metadata`.
 */
export type ProviderFile = {
  name: string;
  alternativeText?: string | null | undefined;
  caption?: string | null | undefined;
  width?: number | null | undefined;
  height?: number | null | undefined;
  formats?: Record<string, unknown> | null | undefined;
  hash: string;
  ext?: string | undefined;
  mime?: string | undefined;
  /** In kilobytes. */
  size?: number | undefined;
  sizeInBytes?: number | undefined;
  /** Missing until the provider uploads the file. */
  url?: string | undefined;
  previewUrl?: string | null | undefined;
  path?: string | null | undefined;
  provider?: string | undefined;
  provider_metadata?: Record<string, unknown> | null | undefined;
  /** Set when the plugin calls `uploadStream` or `replaceStream`. */
  stream?: NodeJS.ReadableStream | undefined;
  /** Set when the plugin calls `upload` or `replace`. */
  buffer?: Buffer | undefined;
};

/** A file the provider stored: a file row, or one of its `formats`. */
export type StoredProviderFile = ProviderFile & { url: string };

/**
 * A file `getSignedUrl` receives. Besides stored files, the upload plugin signs the URLs it finds in
 * rich text and blocks, for which it knows only these fields: `hash` and `ext` come from the URL.
 */
export type SignableProviderFile = Pick<
  StoredProviderFile,
  'url' | 'hash' | 'ext' | 'path' | 'provider'
>;

/**
 * The method's entry in the `actionOptions` of the upload config, which the plugin passes as is.
 *
 * A loose record, not `unknown`: an unannotated parameter such as `customParams = {}` takes this
 * type from the contract, and providers spread it or pass it on to their SDK.
 */
export type ActionOptions = Record<string, any>;

/** The options the upload plugin passes to `checkFileSize`. */
export type CheckFileSizeOptions = {
  /** In bytes. No limit without one. */
  sizeLimit?: number | undefined;
};

/**
 * `upload` and `uploadStream`: a provider implements at least one. The plugin calls
 * `uploadStream` when present, and `upload` otherwise.
 */
type UploadMethods =
  | {
      /** Stores the file and sets its `url`. The file carries a `stream`. */
      uploadStream(file: ProviderFile, options?: ActionOptions): Awaitable<unknown>;
      /** Stores the file and sets its `url`. The file carries a `buffer`. */
      upload?(file: ProviderFile, options?: ActionOptions): Awaitable<unknown>;
    }
  | {
      uploadStream?: undefined;
      /** Stores the file and sets its `url`. The file carries a `buffer`. */
      upload(file: ProviderFile, options?: ActionOptions): Awaitable<unknown>;
    };

/**
 * The object an upload provider module's `init` returns. A provider implements `delete` and at least
 * one of `upload` and `uploadStream`; the other members are optional, and members outside this
 * contract are allowed. Each method may answer synchronously or with a promise.
 *
 * Omit the members you do not implement. At runtime the plugin also tolerates a member set to
 * `undefined`, `null` or `false`: it is not wrapped, so the plugin falls back on `upload`, or on
 * its own default. Methods are read from this object on each call; contract methods are read
 * through its prototype too, but provider-specific members must be enumerable properties.
 */
export type Provider = UploadMethods & {
  /**
   * Replaces a stored file, used over `delete` then `upload`. The new file carries a `buffer`.
   *
   * The options are the `actionOptions.replace` entry. The plugin prefers `replaceStream`, which
   * gets `actionOptions.replaceStream`, so this entry is not read when the provider implements both.
   */
  replace?(
    newFile: ProviderFile,
    oldFile: StoredProviderFile,
    options?: ActionOptions
  ): Awaitable<unknown>;
  /** Like `replace`, used over it. The new file carries a `stream`. */
  replaceStream?(
    newFile: ProviderFile,
    oldFile: StoredProviderFile,
    options?: ActionOptions
  ): Awaitable<unknown>;
  /** Deletes a stored file or one of its `formats`. */
  delete(file: StoredProviderFile, options?: ActionOptions): Awaitable<unknown>;
  /** Throws when the file is too large. Without it, the plugin checks `sizeLimit` itself. */
  checkFileSize?(file: ProviderFile, options: CheckFileSizeOptions): Awaitable<unknown>;
  /** Called only when `isPrivate` answers `true`. Without it, the plugin keeps the file's `url`. */
  getSignedUrl?(file: SignableProviderFile, options?: ActionOptions): Awaitable<{ url: string }>;
  /** Without it, files are public. */
  isPrivate?(): Awaitable<boolean>;
};

/**
 * An upload provider module, such as `@strapi/provider-upload-local`, as the upload plugin loads it.
 * It exports its `name`, and may carry other members.
 *
 * The plugin `require`s the module and reads `init` from it, with no `.default` interop, so the
 * module must be the CommonJS export itself. Check it with `satisfies`, which needs this package
 * only as a type-only dependency:
 *
 * @example
 * import type { Providers } from '@strapi/types';
 *
 * export = {
 *   name: 'cdn',
 *   init(options: { baseUrl: string }) {
 *     return {
 *       async uploadStream(file) { file.url = `${options.baseUrl}/${file.hash}${file.ext}`; },
 *       async delete(file) {},
 *     };
 *   },
 * } satisfies Providers.Upload.Factory<{ baseUrl: string }>;
 *
 * In an application, `factories.createUploadProvider` from `@strapi/strapi` does the same and keeps
 * the module's own type.
 *
 * @template TOptions - The `providerOptions` of the upload config, which `init` receives as is.
 * @template TProvider - The provider `init` returns, with its members outside the contract.
 */
export type Factory<TOptions = Record<string, unknown>, TProvider extends Provider = Provider> = {
  /** The provider name, such as `local`. */
  name: string;
  init(options: TOptions): TProvider;
  [member: string]: unknown;
};
