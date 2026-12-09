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

  // Wrap only real methods: a key declared as `undefined` (e.g. `uploadStream: undefined`) must stay
  // missing, so callers fall back on `upload` and the base provider defaults still apply.
  const providerMethods = _.pickBy(providerInstance, (method) => typeof method === 'function');

  const wrappedProvider = _.mapValues(providerMethods, (method, methodName) => {
    return async (file: File, options = actionOptions[methodName]) =>
      // Every member is called as a method, contract or not
      (providerInstance[methodName] as (file: File, options: unknown) => unknown)(file, options);
  });

  return Object.assign(Object.create(baseProvider), wrappedProvider, { name });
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
