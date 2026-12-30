import { z, strapiID, validateZodSchemaAsync } from '@strapi/utils';

const validateGetNonLocalizedAttributesSchema = z
  .object({
    model: z.string().min(1),
    id: strapiID.nullable().optional(),
    locale: z.string().min(1),
  })
  .strict()
  .superRefine((data, ctx) => {
    let kind: string | undefined;
    try {
      kind = strapi.contentType(data.model as any)?.kind;
    } catch {
      kind = undefined;
    }
    const isSingleType = kind === 'singleType';
    if (!isSingleType && (data.id === undefined || data.id === null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['id'],
        message: 'id is a required field',
      });
    }
  });

const validateGetNonLocalizedAttributesInput = validateZodSchemaAsync(
  validateGetNonLocalizedAttributesSchema
);

const validateFillFromLocaleInputSchema = z
  .object({
    documentId: z.string().nullable().optional(),
    sourceLocale: z.string().min(1),
    targetLocale: z.string().min(1),
    collectionType: z.enum(['collection-types', 'single-types']),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.collectionType !== 'single-types' && !data.documentId) {
      ctx.addIssue({
        code: 'custom',
        path: ['documentId'],
        message: 'documentId is a required field',
      });
    }
  });

const validateFillFromLocaleInput = validateZodSchemaAsync(validateFillFromLocaleInputSchema);

export { validateGetNonLocalizedAttributesInput, validateFillFromLocaleInput };
