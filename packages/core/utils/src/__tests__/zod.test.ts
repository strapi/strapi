import * as z from 'zod/v4';

import { ValidationError } from '../errors';
import { validateZodSchema, validateZodSchemaAsync, z as utilsZ } from '../zod';

describe('Zod export', () => {
  test('uses the same Zod instance as direct zod/v4 imports', () => {
    const schema = utilsZ.object({ name: utilsZ.string() });

    expect(schema).toBeInstanceOf(z.ZodObject);
    expect(utilsZ.ZodError).toBe(z.ZodError);
    expect(validateZodSchema(schema)({ name: 'Article' })).toEqual({ name: 'Article' });
  });
});

describe('validateZodSchemaAsync', () => {
  const schema = z.object({
    code: z.string().refine(async (code) => code !== 'taken', 'Code already used'),
  });

  test('runs asynchronous refinements and returns the parsed data', async () => {
    await expect(validateZodSchemaAsync(schema)({ code: 'free', extra: 1 })).resolves.toEqual({
      code: 'free',
    });
  });

  test('throws the ValidationError that validateZodSchema throws', async () => {
    const error = await validateZodSchemaAsync(schema)({ code: 'taken' }).catch((e) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toBe('Code already used');
    expect(error.details).toEqual({
      errors: [
        { path: ['code'], message: 'Code already used', name: 'ValidationError', value: undefined },
      ],
    });

    const syncError = (() => {
      try {
        return validateZodSchema(z.object({ code: z.string() }))({ code: 1 });
      } catch (e) {
        return e as ValidationError;
      }
    })();
    const asyncError = await validateZodSchemaAsync(z.object({ code: z.string() }))({
      code: 1,
    }).catch((e) => e);

    expect(asyncError.message).toBe(syncError.message);
    expect(asyncError.details).toEqual(syncError.details);
  });
});
