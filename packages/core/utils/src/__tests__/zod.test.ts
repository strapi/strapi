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

describe('validateZodSchemaAsync with many issues', () => {
  const items = z.array(z.object({ id: z.number() }));
  const invalid = (count: number) => Array.from({ length: count }, () => ({ id: 'x' }));

  test('reports the first 100 issues and the total', async () => {
    const error = await validateZodSchemaAsync(items)(invalid(1000)).catch((e) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.details.errors).toHaveLength(100);
    expect(error.details.errors[0].path).toEqual(['0', 'id']);
    expect(error.details.total).toBe(1000);
  });

  test('throws a ValidationError when zod overflows the stack collecting the issues', async () => {
    // zod spreads the issues of an object key into an array: with this many, the spread throws a
    // RangeError in an asynchronous parse.
    const error = await validateZodSchemaAsync(z.object({ body: items }))({
      body: invalid(130_000),
    }).catch((e) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toBe('Too many validation errors');
    expect(error.details).toEqual({
      errors: [
        {
          path: [],
          message: 'Too many validation errors',
          name: 'ValidationError',
          value: undefined,
        },
      ],
    });
  });
});

describe('validateZodSchemaAsync and a ZodError thrown by a refinement', () => {
  test('throws the ValidationError that validateZodSchema throws', async () => {
    const schema = z.object({
      code: z.string().refine((code) => {
        z.string().min(3).parse(code);

        return true;
      }),
    });

    const syncError = (() => {
      try {
        return validateZodSchema(schema)({ code: 'a' });
      } catch (e) {
        return e as ValidationError;
      }
    })();
    const asyncError = await validateZodSchemaAsync(schema)({ code: 'a' }).catch((e) => e);

    expect(syncError).toBeInstanceOf(ValidationError);
    expect(asyncError).toBeInstanceOf(ValidationError);
    expect(asyncError.message).toBe(syncError.message);
    expect(asyncError.details).toEqual(syncError.details);
  });
});

describe('validateZodSchemaAsync and many issues from a throwing refinement', () => {
  test('reports the first 100 issues and the total, as for a failed parse', async () => {
    const schema = z.object({
      items: z.unknown().refine((value) => {
        z.array(z.number()).parse(value);

        return true;
      }),
    });

    const error = await validateZodSchemaAsync(schema)({
      items: Array.from({ length: 1000 }, () => 'x'),
    }).catch((e) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.details.errors).toHaveLength(100);
    expect(error.details.total).toBe(1000);
  });
});
