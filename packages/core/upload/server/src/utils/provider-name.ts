import type { Core } from '@strapi/types';

import type { Config } from '../types';

const getConfiguredName = (strapi: Core.Strapi) =>
  strapi.config.get<Config>('plugin::upload').provider;

/**
 * The name a new file stores in `provider`: the `name` of the provider module, or the `provider`
 * string of the upload config when the module has none.
 */
export const getProviderName = (strapi: Core.Strapi): string => {
  const { name } = strapi.plugin('upload').provider ?? {};

  return typeof name === 'string' && name !== '' ? name : getConfiguredName(strapi);
};

/**
 * Whether the configured provider stored the file. Files store the provider's name, or the
 * configured string when they were uploaded before the provider module had a name (the string
 * may differ from the name, e.g. `AWS-S3` for `aws-s3`), so both match.
 */
export const isProviderFile = (strapi: Core.Strapi, file: { provider?: string | null }) =>
  file.provider === getProviderName(strapi) || file.provider === getConfiguredName(strapi);
