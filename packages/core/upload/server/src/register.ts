import _ from 'lodash';
import sharp from 'sharp';

import { errors, file } from '@strapi/utils';
import type { Core, Providers } from '@strapi/types';

import registerUploadMiddleware from './middlewares/upload';
import { unsignRichtextAndBlocksUrls } from './migrations/unsign-richtext-and-blocks-urls';
import spec from '../../documentation/content-api.json';
import type { Config, File, InputFile } from './types';
import { aiMetadataJob } from './models/ai-metadata-job';
import { registerUploadMcpTools } from './mcp';
import { warnOnSizeLimitMismatch } from './size-limit-warning';
import type { UploadTooLargeDetails } from '../../shared/contracts/files';

const { PayloadTooLargeError } = errors;
const { bytesToHumanReadable, kbytesToBytes } = file;

/**
 * Register upload plugin
 */
export async function register({ strapi }: { strapi: Core.Strapi }) {
  // Register AI metadata job model
  strapi.get('models').add(aiMetadataJob);

  const raw = strapi.config.get<Partial<Config> | null | undefined>('plugin::upload') ?? {};
  // createProvider needs a provider; empty get() (e.g. in tests) still has defaults.
  const uploadConfig = {
    provider: 'local' as const,
    providerOptions: {} as Config['providerOptions'],
    actionOptions: {} as Config['actionOptions'],
    ...raw,
  } as Config;

  // Configure sharp memory management
  const { cache = false, concurrency = 1 } = uploadConfig.sharp ?? {};
  sharp.cache(cache);
  sharp.concurrency(concurrency);

  strapi.plugin('upload').provider = createProvider(uploadConfig);

  warnOnSizeLimitMismatch({ strapi });

  // Rewrites richtext / blocks URLs persisted with a (now expired) signature
  strapi.db.migrations.providers.internal.register(unsignRichtextAndBlocksUrls);

  await registerUploadMiddleware({ strapi });

  // Register phase, before the MCP HTTP server starts during bootstrap.
  registerUploadMcpTools({ strapi });

  if (strapi.plugin('graphql')) {
    const { installGraphqlExtension } = await import('./graphql.js');
    installGraphqlExtension({ strapi });
  }

  if (strapi.plugin('documentation')) {
    strapi
      .plugin('documentation')
      .service('override')
      .registerOverride(spec, {
        pluginOrigin: 'upload',
        excludeFromGeneration: ['upload'],
      });
  }
}

const createProvider = (config: Config) => {
  const { providerOptions, actionOptions = {} } = config;

  const providerName = String(config.provider ?? '').toLowerCase();
  // Documents what the module should be: `require` returns `any`, so nothing is checked here.
  let provider: Providers.Upload.Factory<
    Config['providerOptions'],
    Providers.Upload.Provider & Record<string, unknown>
  >;

  let modulePath;
  try {
    modulePath = require.resolve(`@strapi/provider-upload-${providerName}`);
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'MODULE_NOT_FOUND'
    ) {
      modulePath = providerName;
    } else {
      throw error;
    }
  }

  try {
    provider = require(modulePath);
  } catch (err) {
    const newError = new Error(`Could not load upload provider "${providerName}".`);

    if (err instanceof Error) {
      newError.stack = err.stack;
    }

    throw newError;
  }

  const providerInstance = provider.init(providerOptions);
  // A contract member that is not a function counts as omitted, here and in the wrapper.
  const implementsMethod = (name: string) => typeof providerInstance[name] === 'function';

  if (!implementsMethod('delete')) {
    throw new Error(`The upload provider "${providerName}" doesn't implement the delete method.`);
  }

  if (!implementsMethod('upload') && !implementsMethod('uploadStream')) {
    throw new Error(
      `The upload provider "${providerName}" doesn't implement the uploadStream nor the upload method.`
    );
  }

  if (!implementsMethod('uploadStream')) {
    process.emitWarning(
      `The upload provider "${providerName}" doesn't implement the uploadStream function. Strapi will fallback on the upload method. Some performance issues may occur.`
    );
  }

  return Object.assign(
    Object.create(baseProvider),
    wrapWithActionOptions(providerInstance, actionOptions)
  );
};

// Contract methods whose last (options) argument defaults to `actionOptions[methodName]`,
// grouped by arity: (file, options) and (newFile, oldFile, options).
// Other methods of the provider (e.g. provider-specific helpers) keep their signature.
// The provider's own methods run with `this` bound to the provider instance, so a call like
// `this.upload(file)` inside the provider does not receive `actionOptions`.
const TWO_ARG_METHODS = ['upload', 'uploadStream', 'delete', 'checkFileSize', 'getSignedUrl'];
const THREE_ARG_METHODS = ['replace', 'replaceStream'];

const wrapWithActionOptions = (
  providerInstance: Record<string, unknown>,
  actionOptions: Config['actionOptions']
) => {
  // Which members exist is decided here, at register; the member itself is read on each call, so
  // a provider that reassigns one of its methods after `init` gets the new one called.
  const call = (name: string, args: unknown[]) =>
    (providerInstance[name] as (...args: unknown[]) => unknown).apply(providerInstance, args);
  const implementsMethod = (name: string) => typeof providerInstance[name] === 'function';

  // Only members that are functions are exposed, as on `develop`. A contract method declared with a
  // non-function value (e.g. `uploadStream: undefined`, `isPrivate: false`) stays missing, so
  // callers fall back on `upload` and the base provider defaults still apply. Data members (e.g.
  // `version: 2`) are dropped: a copy taken here would go stale when the provider updates them.
  const wrapped: Record<string, unknown> = _.mapValues(
    _.pickBy(providerInstance, (value) => typeof value === 'function'),
    (_method, name) =>
      (...args: unknown[]) =>
        call(name, args)
  );

  for (const name of TWO_ARG_METHODS) {
    if (implementsMethod(name)) {
      wrapped[name] = async (file: File, options = actionOptions[name]) =>
        call(name, [file, options]);
    }
  }

  for (const name of THREE_ARG_METHODS) {
    if (implementsMethod(name)) {
      wrapped[name] = async (newFile: File, oldFile: File, options = actionOptions[name]) =>
        call(name, [newFile, oldFile, options]);
    }
  }

  if (implementsMethod('isPrivate')) {
    wrapped.isPrivate = async () => call('isPrivate', []);
  }

  return wrapped;
};

const baseProvider = {
  extend(obj: unknown) {
    Object.assign(this, obj);
  },
  checkFileSize(file: InputFile, { sizeLimit }: { sizeLimit: number }) {
    if (sizeLimit && kbytesToBytes(file.size) > sizeLimit) {
      throw new PayloadTooLargeError(
        `${file.originalFilename} exceeds size limit of ${bytesToHumanReadable(sizeLimit)}.`,
        { code: 'SizeLimitExceeded', limit: sizeLimit } satisfies UploadTooLargeDetails
      );
    }
  },
  getSignedUrl(file: File) {
    return file;
  },
  isPrivate() {
    return false;
  },
};
