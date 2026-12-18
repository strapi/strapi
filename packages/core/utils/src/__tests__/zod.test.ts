import * as z from 'zod/v4';

import { ValidationError } from '../errors';
import {
  formatZodErrors,
  strapiID,
  validateZodSchema,
  validateZodSchemaAsync,
  z as utilsZ,
} from '../zod';

describe('Zod export', () => {
  test('uses the same Zod instance as direct zod/v4 imports', () => {
    const schema = utilsZ.object({ name: utilsZ.string() });

    expect(schema).toBeInstanceOf(z.ZodObject);
    expect(utilsZ.ZodError).toBe(z.ZodError);
    expect(validateZodSchema(schema)({ name: 'Article' })).toEqual({ name: 'Article' });
  });

  test('formatZodErrors deduplicates issues by path and preserves first error', () => {
    const schema = z.object({
      name: z
        .string()
        .min(5, 'Too short')
        .regex(/^[A-Z]/, 'Must start with uppercase'),
      age: z.number(),
    });

    const parsed = schema.safeParse({ name: 'a', age: 'nope' });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(formatZodErrors(parsed.error)).toEqual({
        message: 'Too short',
        errors: [
          { path: ['name'], message: 'Too short', name: 'ValidationError', value: undefined },
          {
            path: ['age'],
            message: expect.any(String),
            name: 'ValidationError',
            value: undefined,
          },
        ],
      });
    }
  });

  test('validateZodSchemaAsync validates async schemas and throws ValidationError', async () => {
    const schema = z.object({
      slug: z.string().refine(async (val) => val !== 'taken', 'Slug is taken'),
    });

    const validate = validateZodSchemaAsync(schema);

    await expect(validate({ slug: 'ok' })).resolves.toEqual({ slug: 'ok' });
    await expect(validate({ slug: 'taken' })).rejects.toThrow(ValidationError);
    await expect(validate({ slug: 'taken' }, 'Custom error')).rejects.toThrow('Custom error');
  });

  test('strapiID accepts strings and non-negative integers only', () => {
    expect(strapiID.safeParse('abc').success).toBe(true);
    expect(strapiID.safeParse(0).success).toBe(true);
    expect(strapiID.safeParse(42).success).toBe(true);
    expect(strapiID.safeParse(-1).success).toBe(false);
    expect(strapiID.safeParse(1.5).success).toBe(false);
    expect(strapiID.safeParse(null).success).toBe(false);
  });
});
