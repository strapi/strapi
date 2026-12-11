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

  // Files store this name in `provider`. A module without one keeps the configured string, as
  // stored before modules had a name. `isProviderFile` matches both, so the files stored under the
  // configured string still belong to the provider. A name that differs from the configured string
  // is not warned about: nothing needs fixing, and changing the config to the name would detach
  // the files that store the old string.
  const configuredName = String(config.provider ?? '');
  const name =
    typeof provider.name === 'string' && provider.name !== '' ? provider.name : configuredName;

  const providerInstance = provider.init(providerOptions);

  if (!providerInstance.delete) {
    throw new Error(`The upload provider "${providerName}" doesn't implement the delete method.`);
  }

  if (!providerInstance.upload && !providerInstance.uploadStream) {
    throw new Error(
      `The upload provider "${providerName}" doesn't implement the uploadStream nor the upload method.`
    );
  }

  if (!providerInstance.uploadStream) {
    process.emitWarning(
      `The upload provider "${providerName}" doesn't implement the uploadStream function. Strapi will fallback on the upload method. Some performance issues may occur.`
    );
  }

  return Object.assign(
    Object.create(baseProvider),
    wrapWithActionOptions(providerInstance, actionOptions),
    { name }
  );
};

// Read through the prototype too, so a class-based provider exposes its contract methods.
const CONTRACT_METHODS = [
  'upload',
  'uploadStream',
  'delete',
  'replace',
  'replaceStream',
  'checkFileSize',
  'getSignedUrl',
  'isPrivate',
];
// Called as (newFile, oldFile, options): their options come third.
const REPLACE_METHODS = new Set(['replace', 'replaceStream']);

/**
 * Wraps each method of the provider in an async function whose options argument defaults to
 * `actionOptions[methodName]`: the second argument, or the third for `replace` and `replaceStream`,
 * where a `null` argument or entry also counts as missing.
 * Arguments after the options are forwarded as is. A member that is not a function is dropped, so
 * an `undefined` member counts as missing and the base provider defaults apply.
 */
const wrapWithActionOptions = (
  providerInstance: Record<string, unknown>,
  actionOptions: Config['actionOptions']
) => {
  const isMethod = (name: string) => typeof providerInstance[name] === 'function';
  // Read on each call, with `this` bound to the provider, as a method call on it would be.
  const call = (name: string, args: unknown[]) =>
    (providerInstance[name] as (...args: unknown[]) => unknown).apply(providerInstance, args);

  const methodNames = _.uniq([
    ...Object.keys(_.pickBy(providerInstance, (member) => typeof member === 'function')),
    ...CONTRACT_METHODS.filter(isMethod),
  ]);

  return Object.fromEntries(
    methodNames.map((name) => [
      name,
      REPLACE_METHODS.has(name)
        ? // A `null` entry, such as one from `env.json()`, counts as missing: the base branch never
          // passed replace options, so a `null` there must not reach the provider.
          async (newFile: File, oldFile: File, options?: unknown, ...rest: unknown[]) =>
            call(name, [newFile, oldFile, options ?? actionOptions[name] ?? undefined, ...rest])
        : async (file: File, options = actionOptions[name], ...rest: unknown[]) =>
            call(name, [file, options, ...rest]),
    ])
  );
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
