import { describe, test, expect, vi, beforeEach } from 'vitest';
import { errors, z } from '@strapi/utils';

import { Ability } from '@casl/ability';

import formExtensionsService from '../form-extensions';

import type { AdminUser } from '../../../../shared/contracts/shared';

const saveRole = (data: Record<string, unknown>) => Promise.resolve({ id: 7, ...data });

// What every admin form route has: an authenticated admin and the request's permissions
const request = { user: { id: 1 } as AdminUser, ability: new Ability([]) };

describe('Form extensions service', () => {
  const logError = vi.fn();
  const createService = () =>
    formExtensionsService({ strapi: { log: { error: logError } } as any });

  beforeEach(() => {
    logError.mockReset();
  });

  test('returns the core values as they are when no plugin added params', async () => {
    const formExtensions = createService();
    const { data, save } = await formExtensions.internal_prepare('role', {
      ...request,
      body: { name: 'Editor' },
    });

    expect(data).toEqual({ name: 'Editor' });
    await expect(save(() => saveRole(data))).resolves.toEqual({ id: 7, name: 'Editor' });
  });

  test('reports a plugin ValidationError without field errors at plugins.<pluginId>', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('role', {
      spaces: {
        validate() {
          throw new errors.ValidationError('This space is not allowed');
        },
      },
    });

    const error = await formExtensions
      .internal_prepare('role', {
        ...request,
        body: {},
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(errors.ValidationError);
    expect(error.message).toBe('This space is not allowed');
    expect(error.details.errors).toEqual([
      {
        path: ['plugins', 'spaces'],
        message: 'This space is not allowed',
        name: 'ValidationError',
      },
    ]);
  });

  test.each(['validate', 'beforeSave'] as const)(
    'puts the field errors of a %s ValidationError under plugins.<pluginId>, like the schema',
    async (step) => {
      const formExtensions = createService();
      formExtensions.unstable_addInputParams('role', {
        teams: {
          [step]() {
            throw new errors.ValidationError('Invalid team', {
              code: 'INVALID_TEAM',
              errors: [
                { path: ['id'], message: 'Invalid team', name: 'ValidationError' },
                // A core field name stays under the plugin: a plugin cannot set a core field error
                { path: 'name.first', message: 'Taken', name: 'ValidationError' },
                { message: 'No path', name: 'ValidationError' },
                'Not an object',
                // Lodash paths, and the error's message when the field error has none
                { path: 'teams[0].id' },
              ],
            });
          },
        },
      });

      const error = await formExtensions
        .internal_prepare('role', {
          ...request,
          body: { name: 'Editor' },
        })
        .catch((e) => e);

      expect(error).toBeInstanceOf(errors.ValidationError);
      expect(error.message).toBe('Invalid team');
      expect(error.details).toEqual({
        code: 'INVALID_TEAM',
        errors: [
          { path: ['plugins', 'teams', 'id'], message: 'Invalid team', name: 'ValidationError' },
          {
            path: ['plugins', 'teams', 'name', 'first'],
            message: 'Taken',
            name: 'ValidationError',
          },
          { path: ['plugins', 'teams'], message: 'No path', name: 'ValidationError' },
          { path: ['plugins', 'teams'], message: 'Invalid team', name: 'ValidationError' },
          {
            path: ['plugins', 'teams', 'teams', '0', 'id'],
            message: 'Invalid team',
            name: 'ValidationError',
          },
        ],
      });
    }
  );

  test('refuses values of a plugin that added no params to the form', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('user', { spaces: {} });

    await expect(
      formExtensions.internal_prepare('role', {
        ...request,
        body: { plugins: { spaces: {} } },
      })
    ).rejects.toThrow('Invalid key plugins.spaces');
  });

  test('checks the values with the schema and reports the path under plugins', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('role', {
      spaces: { schema: (z) => z.object({ availableIn: z.array(z.string()).min(1) }) },
    });

    const error = await formExtensions
      .internal_prepare('role', {
        ...request,
        body: { plugins: { spaces: { availableIn: [] } } },
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(errors.ValidationError);
    expect(error.details.errors[0].path).toEqual(['plugins', 'spaces', 'availableIn']);
  });

  test('runs the plugin steps before core, then saves and runs afterSave', async () => {
    const steps: string[] = [];
    const formExtensions = createService();
    // Collected, then checked after the request: an expect inside afterSave would be caught
    const validate = vi.fn(() => {
      steps.push('validate');
    });
    const afterSave = vi.fn(() => {
      steps.push('afterSave');
    });

    formExtensions.unstable_addInputParams('user', {
      spaces: {
        schema: z.object({ space: z.string().trim() }),
        validate,
        beforeSave({ data }) {
          steps.push('beforeSave');
          return { ...data, roles: [1, 2] };
        },
        afterSave,
      },
    });

    const { data, save } = await formExtensions.internal_prepare('user', {
      ...request,
      body: { roles: [] as number[], plugins: { spaces: { space: ' france ' } } },
    });

    // Core checks what the plugins return, here roles the plugin merged in
    expect(data).toEqual({ roles: [1, 2] });

    await save(() => {
      steps.push('save');
      return saveRole(data);
    });

    expect(steps).toEqual(['validate', 'beforeSave', 'save', 'afterSave']);
    // The values have the type the schema returns; on create, afterSave gets the saved id
    expect(validate).toHaveBeenCalledWith({ ...request, values: { space: 'france' } });
    expect(afterSave).toHaveBeenCalledWith({
      ...request,
      values: { space: 'france' },
      entityId: 7,
    });
  });

  test('gives every step of an update the id core matched', async () => {
    const formExtensions = createService();
    const steps = {
      validate: vi.fn(),
      beforeSave: vi.fn(({ data }) => data),
      afterSave: vi.fn(),
    };
    formExtensions.unstable_addInputParams('user', { spaces: steps });

    const { data, save } = await formExtensions.internal_prepare('user', {
      ...request,
      body: { firstname: 'Kai' },
      entityId: 3,
    });
    await save(() => Promise.resolve({ id: 3, ...data }));

    expect(steps.validate).toHaveBeenCalledWith(expect.objectContaining({ entityId: 3 }));
    expect(steps.beforeSave).toHaveBeenCalledWith(expect.objectContaining({ entityId: 3 }));
    expect(steps.afterSave).toHaveBeenCalledWith(expect.objectContaining({ entityId: 3 }));
  });

  test('gives every step of a create the entity it starts from', async () => {
    const formExtensions = createService();
    const steps = {
      validate: vi.fn(),
      beforeSave: vi.fn(({ data }) => data),
      afterSave: vi.fn(),
    };
    formExtensions.unstable_addInputParams('release', { spaces: steps });

    const { data, save } = await formExtensions.internal_prepare('release', {
      ...request,
      body: { name: 'Retry' },
      copyOf: 4,
    });
    await save(() => Promise.resolve({ id: 9, ...data }));

    expect(steps.validate).toHaveBeenCalledWith(expect.objectContaining({ copyOf: 4 }));
    expect(steps.beforeSave).toHaveBeenCalledWith(expect.objectContaining({ copyOf: 4 }));
    expect(steps.afterSave).toHaveBeenCalledWith(
      expect.objectContaining({ copyOf: 4, entityId: 9 })
    );
  });

  test('runs a plugin check also when the body has none of its values', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('content-api-token', {
      spaces: {
        validate({ values }) {
          if (values === undefined) {
            throw new errors.ValidationError('A space is required');
          }
        },
      },
    });

    await expect(
      formExtensions.internal_prepare('content-api-token', {
        ...request,
        body: {},
      })
    ).rejects.toThrow('A space is required');
  });

  test('does not call afterSave when nothing was saved, and fails the save when it throws', async () => {
    const formExtensions = createService();
    const afterSave = vi.fn().mockRejectedValue(new Error('Plugin save failed'));
    formExtensions.unstable_addInputParams('role', { spaces: { afterSave } });

    const { save } = await formExtensions.internal_prepare('role', {
      ...request,
      body: {},
    });

    await expect(save(() => Promise.resolve(null))).resolves.toBeNull();
    // A service that reads before it writes, such as the upload folder update, resolves undefined
    await expect(save(() => Promise.resolve(undefined))).resolves.toBeUndefined();
    expect(afterSave).not.toHaveBeenCalled();

    await expect(save(() => saveRole({}))).rejects.toThrow(
      'the afterSave step of "spaces" failed after core saved entity 7'
    );
  });

  test('refuses an unknown form and a param added twice', () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('role', { spaces: {} });

    expect(() =>
      // @ts-expect-error - not a form plugins can extend
      formExtensions.unstable_addInputParams('webhook', { spaces: {} })
    ).toThrow('"webhook" is not a form plugins can extend');
    expect(() => formExtensions.unstable_addInputParams('role', { spaces: {} })).toThrow(
      'param "spaces" has already been added to the role form'
    );
  });

  test('keeps the details of a plugin ValidationError', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('role', {
      spaces: {
        validate() {
          throw new errors.ValidationError('This space is full', { code: 'SPACE_FULL' });
        },
      },
    });

    const error = await formExtensions
      .internal_prepare('role', {
        ...request,
        body: {},
      })
      .catch((e) => e);

    expect(error.details).toEqual({
      code: 'SPACE_FULL',
      errors: [
        { path: ['plugins', 'spaces'], message: 'This space is full', name: 'ValidationError' },
      ],
    });
  });

  test('reports a refused plugins value with a path under plugins', async () => {
    const formExtensions = createService();

    const notAnObject = await formExtensions
      .internal_prepare('role', {
        ...request,
        body: { plugins: 'spaces' },
      })
      .catch((e) => e);
    const unknownKey = await formExtensions
      .internal_prepare('role', {
        ...request,
        body: { plugins: { other: {} } },
      })
      .catch((e) => e);

    expect(notAnObject.details.errors[0].path).toEqual(['plugins']);
    expect(unknownKey.details.errors[0].path).toEqual(['plugins', 'other']);
  });

  test('chains beforeSave steps and refuses one that returns no object', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('user', {
      spaces: { beforeSave: ({ data }) => ({ ...data, roles: [1] }) },
      teams: { beforeSave: ({ data }) => ({ ...data, firstname: `${data.firstname} (team)` }) },
    });

    const { data } = await formExtensions.internal_prepare('user', {
      ...request,
      body: { firstname: 'Kai' },
    });

    expect(data).toEqual({ firstname: 'Kai (team)', roles: [1] });

    const broken = createService();
    // @ts-expect-error - a plugin that forgot to return the core values
    broken.unstable_addInputParams('role', { spaces: { beforeSave: () => undefined } });

    await expect(
      broken.internal_prepare('role', {
        ...request,
        body: {},
      })
    ).rejects.toThrow('the beforeSave step of "spaces" must return the core values as an object');
  });

  test('answers an afterSave ValidationError as a server error, the entity being saved', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('role', {
      spaces: {
        afterSave() {
          throw new errors.ValidationError('Too late to refuse');
        },
      },
    });

    const { save } = await formExtensions.internal_prepare('role', {
      ...request,
      body: {},
    });
    const error = await save(() => saveRole({})).catch((e) => e);

    expect(error).not.toBeInstanceOf(errors.ValidationError);
    expect(error.cause).toBeInstanceOf(errors.ValidationError);
  });

  test('checks plugin values with an async schema', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('role', {
      spaces: {
        schema: z.object({ space: z.string() }).refine(async ({ space }) => space !== 'full', {
          message: 'This space is full',
          path: ['space'],
        }),
      },
    });

    const error = await formExtensions
      .internal_prepare('role', {
        ...request,
        body: { plugins: { spaces: { space: 'full' } } },
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(errors.ValidationError);
    expect(error.details.errors[0].path).toEqual(['plugins', 'spaces', 'space']);
  });

  test('hands a body that is not an object to core as sent, without plugin steps', async () => {
    const formExtensions = createService();
    const validate = vi.fn();
    formExtensions.unstable_addInputParams('role', { spaces: { validate } });

    const { data, save } = await formExtensions.internal_prepare('role', {
      ...request,
      body: [],
    });

    expect(data).toEqual([]);
    expect(validate).not.toHaveBeenCalled();
    await expect(save(() => saveRole({}))).resolves.toEqual({ id: 7 });
  });

  test('runs every afterSave when one fails, then answers one server error naming the failures', async () => {
    const formExtensions = createService();
    const teamsAfterSave = vi.fn();
    formExtensions.unstable_addInputParams('role', {
      spaces: {
        afterSave() {
          throw new Error('spaces failed');
        },
      },
      teams: { afterSave: teamsAfterSave },
      labels: {
        afterSave() {
          throw new Error('labels failed');
        },
      },
    });

    const { save } = await formExtensions.internal_prepare('role', {
      ...request,
      body: {},
    });
    const error = await save(() => saveRole({})).catch((e) => e);

    expect(teamsAfterSave).toHaveBeenCalled();
    // The server log names each failing plugin with its error; clients get a generic 500
    expect(logError).toHaveBeenCalledWith(
      expect.stringMatching(
        /^admin::form-extensions: the afterSave step of "spaces" failed after core saved entity 7: Error: spaces failed\n\s+at /
      )
    );
    expect(logError).toHaveBeenCalledTimes(2);
    expect(error.message).toBe(
      'admin::form-extensions: the afterSave step of "spaces", "labels" failed after core saved entity 7'
    );
    expect(error.cause).toBeInstanceOf(AggregateError);
    expect(error.cause.errors.map((e: Error) => e.message)).toEqual([
      'spaces failed',
      'labels failed',
    ]);
  });

  test('deletes a created entity when an afterSave fails, and still answers a server error', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('role', {
      spaces: {
        afterSave() {
          throw new Error('spaces failed');
        },
      },
    });
    const undo = vi.fn();

    const { save } = await formExtensions.internal_prepare('role', {
      ...request,
      body: {},
    });

    await expect(save(() => saveRole({}), undo)).rejects.toThrow(
      'the afterSave step of "spaces" failed after core saved entity 7, which core deleted'
    );
    expect(undo).toHaveBeenCalledWith({ id: 7 });
  });

  test('logs a failed delete and answers the afterSave error', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('role', {
      spaces: {
        afterSave() {
          throw new Error('spaces failed');
        },
      },
    });
    const undo = vi.fn().mockRejectedValue(new Error('delete failed'));

    const { save } = await formExtensions.internal_prepare('role', {
      ...request,
      body: {},
    });
    const error = await save(() => saveRole({}), undo).catch((e) => e);

    expect(error.message).toBe(
      'admin::form-extensions: the afterSave step of "spaces" failed after core saved entity 7'
    );
    expect(error.cause).toEqual(expect.objectContaining({ message: 'spaces failed' }));
    expect(logError).toHaveBeenCalledWith(
      expect.stringContaining(
        'admin::form-extensions: could not delete entity 7 after its afterSave failed: Error: delete failed'
      )
    );
  });

  test('does not delete the entity when every afterSave succeeds', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('role', { spaces: { afterSave: vi.fn() } });
    const undo = vi.fn();

    const { save } = await formExtensions.internal_prepare('role', {
      ...request,
      body: {},
    });

    await expect(save(() => saveRole({}), undo)).resolves.toEqual({ id: 7 });
    expect(undo).not.toHaveBeenCalled();
  });

  test('refuses a validate step that returns a value instead of throwing', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('role', {
      // @ts-expect-error - a plugin that returns false to refuse, as with yup's test()
      spaces: { validate: () => false },
    });

    await expect(
      formExtensions.internal_prepare('role', {
        ...request,
        body: {},
      })
    ).rejects.toThrow('the validate step of "spaces" returned a value');
  });

  test('refuses a schema that is not a Zod schema when the param is added', () => {
    const formExtensions = createService();

    expect(() =>
      formExtensions.unstable_addInputParams('role', {
        // @ts-expect-error - a yup schema
        spaces: { schema: { validate: () => true } },
      })
    ).toThrow('the schema of "spaces" must be a Zod schema');
  });

  test.each([
    ['a factory that returns nothing', () => undefined],
    ['null', null],
    ['false', false],
  ])('refuses %s as a schema', (_, schema) => {
    const formExtensions = createService();

    expect(() =>
      formExtensions.unstable_addInputParams('role', {
        // @ts-expect-error - not a Zod schema
        spaces: { schema },
      })
    ).toThrow('the schema of "spaces" must be a Zod schema');
  });

  test('gives no values to a plugin whose id is an Object.prototype key', async () => {
    const formExtensions = createService();
    const validate = vi.fn();
    formExtensions.unstable_addInputParams('role', { constructor: { validate } });

    await formExtensions.internal_prepare('role', {
      ...request,
      body: { name: 'Editor' },
    });

    expect(validate).toHaveBeenCalledWith(expect.objectContaining({ values: undefined }));
  });

  test('reports a ValidationError thrown by an async refine at plugins.<pluginId>', async () => {
    const formExtensions = createService();
    formExtensions.unstable_addInputParams('role', {
      spaces: {
        schema: z.object({}).refine(async () => {
          throw new errors.ValidationError('Space lookup refused');
        }),
      },
    });

    const error = await formExtensions
      .internal_prepare('role', {
        ...request,
        body: { plugins: { spaces: {} } },
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(errors.ValidationError);
    expect(error.details.errors?.[0]?.path).toEqual(['plugins', 'spaces']);
  });

  test('refuses values for a plugin that added no schema', async () => {
    const formExtensions = createService();
    const validate = vi.fn();
    formExtensions.unstable_addInputParams('role', { spaces: { validate } });

    const error = await formExtensions
      .internal_prepare('role', {
        ...request,
        body: { plugins: { spaces: { any: 'json' } } },
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(errors.ValidationError);
    expect(error.details.errors[0].path).toEqual(['plugins', 'spaces']);
    expect(validate).not.toHaveBeenCalled();

    await formExtensions.internal_prepare('role', {
      ...request,
      body: {},
    });

    expect(validate).toHaveBeenCalledWith(expect.objectContaining({ values: undefined }));
  });

  test('refuses values for a plugin without a schema before any plugin step runs', async () => {
    const formExtensions = createService();
    const firstValidate = vi.fn();
    const firstSchema = vi.fn((value: unknown) => value);
    formExtensions.unstable_addInputParams('role', {
      first: { schema: z.unknown().transform(firstSchema), validate: firstValidate },
      second: { validate: vi.fn() },
    });

    const error = await formExtensions
      .internal_prepare('role', {
        ...request,
        body: { plugins: { first: {}, second: { any: 'json' } } },
      })
      .catch((e) => e);

    expect(error.message).toBe('plugins.second takes no values');
    expect(error.details.errors[0].path).toEqual(['plugins', 'second']);
    expect(firstSchema).not.toHaveBeenCalled();
    expect(firstValidate).not.toHaveBeenCalled();
  });

  test('hands the request ability and user to every plugin step', async () => {
    const formExtensions = createService();
    const steps = { validate: vi.fn(), beforeSave: vi.fn(({ data }) => data), afterSave: vi.fn() };
    formExtensions.unstable_addInputParams('role', { spaces: steps });
    const ability = { can: () => false } as any;
    const user = { id: 1 } as any;

    const { save } = await formExtensions.internal_prepare('role', {
      ...request,
      body: {},
      ability,
      user,
    });
    await save(() => saveRole({}));

    for (const step of Object.values(steps)) {
      expect(step).toHaveBeenCalledWith(expect.objectContaining({ ability, user }));
    }
  });

  describe('read-only reasons', () => {
    const user = { id: 1 } as never;
    const ability = new Ability([]);
    const context = { user, ability };

    test('marks the entities a plugin gives a reason for, and leaves the others as they are', async () => {
      const formExtensions = createService();
      const seen: unknown[] = [];
      formExtensions.unstable_addReadOnlyReasons('role', {
        spaces(args) {
          seen.push(args);
          return args.entityId === 2 ? 'Shared roles are edited in the Control center.' : null;
        },
      });

      const roles = [
        { id: 1, name: 'Editor' },
        { id: 2, name: 'Shared' },
      ];
      const marked = await formExtensions.internal_markReadOnly('role', roles, context);

      expect(marked[0]).toBe(roles[0]);
      expect(marked[1]).toEqual({
        id: 2,
        name: 'Shared',
        readOnly: true,
        readOnlyReason: 'Shared roles are edited in the Control center.',
      });
      expect(seen).toEqual([
        { user, ability, entityId: 1 },
        { user, ability, entityId: 2 },
      ]);
    });

    test('takes the first reason in the order plugins added them', async () => {
      const formExtensions = createService();
      formExtensions.unstable_addReadOnlyReasons('role', {
        spaces: () => undefined,
        teams: () => 'Team roles are edited by the team owner.',
        labels: () => 'Labelled roles are locked.',
      });

      const [role] = await formExtensions.internal_markReadOnly('role', [{ id: 1 }], context);

      expect(role).toEqual({
        id: 1,
        readOnly: true,
        readOnlyReason: 'Team roles are edited by the team owner.',
      });
    });

    test('refuses a change to a read-only entity with the reason', async () => {
      const formExtensions = createService();
      formExtensions.unstable_addReadOnlyReasons('role', {
        spaces: ({ entityId }) => (entityId === 2 ? 'Shared roles are edited elsewhere.' : null),
      });

      await expect(
        formExtensions.internal_assertNotReadOnly('role', [{ id: 1 }], context)
      ).resolves.toBeUndefined();

      const error = await formExtensions
        .internal_assertNotReadOnly('role', [{ id: 1 }, { id: 2 }], context)
        .catch((e) => e);

      expect(error).toBeInstanceOf(errors.ApplicationError);
      expect(error.message).toBe('Shared roles are edited elsewhere.');
      expect(error.details).toEqual({ readOnly: true });
    });

    test('treats an empty or blank reason as no reason, and trims the others', async () => {
      const formExtensions = createService();
      formExtensions.unstable_addReadOnlyReasons('role', {
        spaces: ({ entityId }) =>
          ({ 1: '', 2: '   ', 3: '  Shared roles are locked. ' })[entityId as 1],
      });

      const roles = [{ id: 1 }, { id: 2 }, { id: 3 }];
      const marked = await formExtensions.internal_markReadOnly('role', roles, context);

      expect(marked[0]).toBe(roles[0]);
      expect(marked[1]).toBe(roles[1]);
      expect(marked[2]).toEqual({
        id: 3,
        readOnly: true,
        readOnlyReason: 'Shared roles are locked.',
      });
    });

    test('adds no reason of a call when one of its reasons is invalid', async () => {
      const formExtensions = createService();

      expect(() =>
        formExtensions.unstable_addReadOnlyReasons('role', {
          spaces: () => 'Shared roles are locked.',
          // @ts-expect-error - not a function
          teams: 'Team roles are locked.',
        })
      ).toThrow('unstable_addReadOnlyReasons: the reason of "teams" must be a function');

      await expect(
        formExtensions.internal_markReadOnly('role', [{ id: 1 }], context)
      ).resolves.toEqual([{ id: 1 }]);
    });

    test('changes nothing when no plugin added a reason', async () => {
      const formExtensions = createService();
      const roles = [{ id: 1 }];

      await expect(formExtensions.internal_markReadOnly('role', roles, context)).resolves.toEqual([
        roles[0],
      ]);
      await expect(
        formExtensions.internal_assertNotReadOnly('role', roles, context)
      ).resolves.toBeUndefined();
    });

    test('takes reasons for releases too', async () => {
      const formExtensions = createService();

      formExtensions.unstable_addReadOnlyReasons('release', {
        spaces: ({ entityId }) => (entityId === 1 ? 'Managed from the Control center' : null),
      });

      await expect(
        formExtensions.internal_markReadOnly('release', [{ id: 1 }, { id: 2 }], context)
      ).resolves.toEqual([
        { id: 1, readOnly: true, readOnlyReason: 'Managed from the Control center' },
        { id: 2 },
      ]);
      await expect(
        formExtensions.internal_assertNotReadOnly('release', [{ id: 1 }], context)
      ).rejects.toThrow('Managed from the Control center');
    });

    test('refuses other forms, a reason added twice, and a reason that is not a string', async () => {
      const formExtensions = createService();

      expect(() =>
        formExtensions.unstable_addReadOnlyReasons('user', { spaces: () => null })
      ).toThrow('"user" entities cannot be read-only');
      expect(() =>
        // @ts-expect-error - not a function
        formExtensions.unstable_addReadOnlyReasons('role', { spaces: 'Shared' })
      ).toThrow('the reason of "spaces" must be a function');

      // @ts-expect-error - a plugin that returns true instead of a reason
      formExtensions.unstable_addReadOnlyReasons('role', { spaces: () => true });

      expect(() =>
        formExtensions.unstable_addReadOnlyReasons('role', { spaces: () => null })
      ).toThrow('a reason of "spaces" has already been added to the role form');
      await expect(
        formExtensions.internal_markReadOnly('role', [{ id: 1 }], context)
      ).rejects.toThrow('the read-only reason of "spaces" must be a string');
    });
  });
});
