import { z, validateZodSchemaAsync } from '@strapi/utils';

const settingsSchema = z.object({
  aiLocalizations: z.boolean().default(false),
});

export default validateZodSchemaAsync(settingsSchema);

export type Settings = z.infer<typeof settingsSchema>;
