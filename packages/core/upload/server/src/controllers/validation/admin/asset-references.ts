import { z, validateZodSchema } from '@strapi/utils';

import { USAGE_COUNT_MAX_FILES, USAGE_COUNT_MAX_FOLDERS } from '../../../constants';

const findReferencesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).default(10),
  status: z.enum(['published', 'modified', 'draft']).optional(),
  search: z.string().optional(),
});

export const validateFindReferencesQuery = validateZodSchema(findReferencesQuerySchema);

// Numeric strings are accepted, as `POST /upload/actions/bulk-delete` takes the same selection. The
// union comes first because coercing alone would also turn `true` or `[1]` into an id.
const id = z
  .union([z.number(), z.string()])
  .pipe(z.coerce.number<number | string>().int().positive());

const uniqueIds = (max: number) =>
  z
    .array(id)
    .max(max)
    .default([])
    .transform((ids) => [...new Set(ids)]);

const findUsageCountsBodySchema = z.object({
  fileIds: uniqueIds(USAGE_COUNT_MAX_FILES),
  folderIds: uniqueIds(USAGE_COUNT_MAX_FOLDERS),
});

export const validateFindUsageCountsBody = validateZodSchema(findUsageCountsBodySchema);
