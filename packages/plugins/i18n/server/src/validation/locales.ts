import { z, validateZodSchemaAsync } from '@strapi/utils';

import { isoLocales } from '../constants';

const allowedLocaleCodes = isoLocales.map((locale) => locale.code) as [string, ...string[]];

const createLocaleSchema = z
  .object({
    name: z.string().max(50).nullable().optional(),
    code: z.enum(allowedLocaleCodes),
    isDefault: z.boolean(),
  })
  .strict();

const updateLocaleSchema = z
  .object({
    name: z.string().min(1).max(50).nullable().optional(),
    isDefault: z.boolean().optional(),
  })
  .strict();

const validateCreateLocaleInput = validateZodSchemaAsync(createLocaleSchema);
const validateUpdateLocaleInput = validateZodSchemaAsync(updateLocaleSchema);

export { validateCreateLocaleInput, validateUpdateLocaleInput };
