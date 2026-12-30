import { z } from '@strapi/utils';
import type { UID } from '@strapi/types';
import { validateZodAsync } from '../../validation/zod';

interface Options {
  allowMultipleLocales?: boolean;
}

const singleLocaleSchema = z.string().nullable().optional();

const multipleLocaleSchema = z.union([z.array(z.string()), z.string().nullable()]).optional();

const statusSchema = z.enum(['draft', 'published'], { error: 'Invalid status' }).optional();

/**
 * From a request or query object, validates and returns the locale and status of the document.
 * A null or empty locale means no locale, so it is returned as undefined, like an absent one.
 * If the status is not provided, it is left undefined and the Document Service applies its default.
 */
export const getDocumentLocaleAndStatus = async (
  request: any,
  model: UID.Schema,
  opts: Options = { allowMultipleLocales: false }
) => {
  const { allowMultipleLocales } = opts;
  const { locale, status: providedStatus, ...rest } = request || {};

  // Do not default the status for models without Draft & Publish: a status filter on the root
  // query also applies to populated Draft & Publish relations, which would hide draft relations.
  const status = providedStatus;

  const schema = z.object({
    locale: allowMultipleLocales ? multipleLocaleSchema : singleLocaleSchema,
    status: statusSchema,
  });

  await validateZodAsync(schema)(request);

  return { locale: locale === null || locale === '' ? undefined : locale, status, ...rest };
};
