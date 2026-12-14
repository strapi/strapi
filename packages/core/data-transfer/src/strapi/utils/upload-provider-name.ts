import type { Core } from '@strapi/types';

/**
 * The name a file uploaded now stores in `provider`, as the upload plugin sets it: the `name` of
 * the upload provider module, or the configured `provider` string when the module has none.
 */
export const getUploadProviderName = (
  strapi: Core.Strapi,
  configured: string | undefined
): string | undefined => {
  const name: unknown = strapi.plugins?.upload?.provider?.name;

  return typeof name === 'string' && name !== '' ? name : configured;
};

/**
 * Whether the configured upload provider stored a file. Files store the provider's name, or the
 * configured string when they were uploaded before the module had a name, so both match.
 */
export const isUploadProviderFile = (
  strapi: Core.Strapi,
  fileProvider: string | null | undefined,
  configured: string | undefined
) =>
  fileProvider !== undefined &&
  fileProvider !== null &&
  (fileProvider === configured || fileProvider === getUploadProviderName(strapi, configured));
