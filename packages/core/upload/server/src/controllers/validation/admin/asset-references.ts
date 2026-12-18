import { z, validateZodSchema } from '@strapi/utils';

const findReferencesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).default(10),
  status: z.enum(['published', 'modified', 'draft']).optional(),
  search: z.string().optional(),
});

export const validateFindReferencesQuery = validateZodSchema(findReferencesQuerySchema);

const uniqueIds = z
  .array(z.number().int().positive())
  .default([])
  .transform((ids) => [...new Set(ids)]);

const findUsageCountsBodySchema = z.object({
  fileIds: uniqueIds,
  folderIds: uniqueIds,
});

export const validateFindUsageCountsBody = validateZodSchema(findUsageCountsBodySchema);
