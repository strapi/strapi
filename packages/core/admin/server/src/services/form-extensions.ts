import { toPath } from 'lodash';
import { errors } from '@strapi/utils';
import * as z from 'zod/v4';

import type { Ability } from '@casl/ability';
import type { Core, Data } from '@strapi/types';
import type { AdminUser } from '../../../shared/contracts/shared';

/** The admin forms whose body can carry plugin values, under `plugins.<pluginId>` */
const FORMS = [
  'role',
  'user',
  'content-api-token',
  'upload-folder',
  'upload-file',
  'release',
] as const;

type ExtensibleForm = (typeof FORMS)[number];

type FormData = Record<string, unknown>;

interface FormContext {
  /**
   * The admin user who sends the form. With an admin token, the token's owner. Always set: every
   * route that runs the plugin steps requires an authenticated admin
   */
  user: AdminUser;
  /**
   * What the request may do: the user's permissions, or an admin token's own, narrower ones.
   * Authorise with it, not with `user.roles`: a token can do less than its owner
   */
  ability: Ability;
  /** The id of the entity the form updates, as core matched it. Missing on create */
  entityId?: Data.ID;
  /**
   * The entity a create starts from, as core matched it: the source release of "Create from
   * skipped entries". Missing otherwise
   */
  copyOf?: Data.ID;
}

/** Values have the type the schema returns, and are `undefined` when the body has none */
interface FormInputParam<TSchema extends z.ZodType = z.ZodType> {
  /** Zod schema or factory for the plugin's values, checked when the body has them */
  schema?: TSchema | ((zod: typeof z) => TSchema);
  /** Checks that need more than the shape. Runs before core checks, also when the body has no values */
  validate?: (
    args: FormContext & { values: z.output<TSchema> | undefined }
  ) => void | Promise<void>;
  /** Returns the core values to check and save, for example with a field the plugin manages */
  beforeSave?: (
    args: FormContext & { values: z.output<TSchema> | undefined; data: FormData }
  ) => FormData | Promise<FormData>;
  /**
   * Runs once core has saved the entity. A failure answers 500: on create, core deletes the
   * entity; on update, it stays saved
   */
  afterSave?: (
    args: FormContext & { values: z.output<TSchema> | undefined; entityId: Data.ID }
  ) => void | Promise<void>;
}

type ResolvedInputParam = Omit<FormInputParam, 'schema'> & { schema?: z.ZodType };

/**
 * Why a plugin keeps an entity from being changed, or nothing to let core change it. The reason
 * is shown to the admin user, so write it for them.
 */
type ReadOnlyReason = (
  args: ReadOnlyContext & { entityId: Data.ID }
) => string | null | undefined | Promise<string | null | undefined>;

/** What core passes for the read-only checks: the form context, per entity instead of one id */
type ReadOnlyContext = Omit<FormContext, 'entityId' | 'copyOf'>;

/** The forms whose entities a plugin can make read-only */
const READ_ONLY_FORMS: ExtensibleForm[] = ['role', 'release'];

/**
 * `undo` (create only) removes the entity core just created when an `afterSave` fails, so the
 * request can be sent again: a kept entity would make it fail as a duplicate name or email.
 */
// `null` or, with strict types, `undefined`: nothing was saved, and the steps after the save do not run
type Save = <
  TEntity extends { id: Data.ID } | null | (Core.IsStrict extends true ? undefined : never),
>(
  saveEntity: () => Promise<TEntity>,
  undo?: (entity: NonNullable<TEntity>) => Promise<unknown>
) => Promise<TEntity>;

// The stack starts with the message
const describeError = (error: unknown) =>
  error instanceof Error ? (error.stack ?? error.message) : String(error);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** A 400 with a field error at `path`, like core's validation errors */
const fieldError = (message: string, path: string[], details: object = {}) =>
  new errors.ValidationError(message, {
    ...details,
    errors: [{ path, message, name: 'ValidationError' }],
  });

/** A field error's path as segments: `teams[0].id` and `['teams', 0, 'id']` give the same one */
const fieldPath = (path: unknown): string[] => {
  if (Array.isArray(path)) {
    return path.map(String);
  }

  return typeof path === 'string' || typeof path === 'number' ? toPath(path) : [];
};

/**
 * Runs a plugin step. A `ValidationError` is reported under `plugins.<pluginId>`, like the
 * schema's errors: at `plugins.<pluginId>` without field errors, else each path is put under it.
 * The admin then shows it on the plugin's field, and a plugin cannot set an error on a core field.
 */
const runPluginStep = async <T>(pluginId: string, step: () => T | Promise<T>) => {
  try {
    return await step();
  } catch (error) {
    if (!(error instanceof errors.ValidationError)) {
      throw error;
    }

    const details: Record<string, unknown> = isRecord(error.details) ? error.details : {};
    const fieldErrors: unknown[] = Array.isArray(details.errors) ? details.errors : [];

    if (fieldErrors.length === 0) {
      throw fieldError(error.message, ['plugins', pluginId], details);
    }

    throw new errors.ValidationError(error.message, {
      ...details,
      errors: fieldErrors.map((fieldErr) => {
        const { path, ...rest }: Record<string, unknown> = isRecord(fieldErr) ? fieldErr : {};
        return {
          name: 'ValidationError',
          ...rest,
          // The admin shows the message on the field: without one, the error's own
          message: typeof rest.message === 'string' ? rest.message : error.message,
          path: ['plugins', pluginId, ...fieldPath(path)],
        };
      }),
    });
  }
};

const formExtensionsService = ({ strapi }: { strapi: Core.Strapi }) => {
  const params = Object.fromEntries(FORMS.map((form) => [form, new Map()])) as Record<
    ExtensibleForm,
    Map<string, ResolvedInputParam>
  >;

  /**
   * Lets plugins send their own values with a core admin form, under `plugins.<pluginId>`.
   * Keys are plugin ids. Core refuses values no plugin added, and never stores plugin values.
   */
  const addInputParams = <TSchemas extends Record<string, z.ZodType>>(
    form: ExtensibleForm,
    options: { [PluginId in keyof TSchemas]: FormInputParam<TSchemas[PluginId]> }
  ) => {
    if (!FORMS.includes(form)) {
      throw new Error(
        `unstable_addInputParams: "${form}" is not a form plugins can extend. Use one of: ${FORMS.join(', ')}`
      );
    }

    for (const [pluginId, { schema, ...param }] of Object.entries(
      options as Record<string, FormInputParam>
    )) {
      if (params[form].has(pluginId)) {
        throw new Error(
          `unstable_addInputParams: param "${pluginId}" has already been added to the ${form} form`
        );
      }

      const resolvedSchema = typeof schema === 'function' ? schema(z) : schema;

      if (schema !== undefined && typeof resolvedSchema?.safeParseAsync !== 'function') {
        throw new Error(
          `unstable_addInputParams: the schema of "${pluginId}" must be a Zod schema, from \`z\` in @strapi/utils or the factory argument`
        );
      }

      params[form].set(pluginId, { ...param, schema: resolvedSchema });
    }
  };

  const parseInput = async (form: ExtensibleForm, input: unknown, context: FormContext) => {
    if (input !== undefined && input !== null && !isRecord(input)) {
      throw fieldError('plugins must be an object', ['plugins']);
    }

    // No prototype: a plugin id such as `constructor` must not read an inherited value
    const values: Record<string, unknown> = Object.assign(
      Object.create(null),
      isRecord(input) ? input : {}
    );

    // Refused before any plugin code runs
    for (const key of Object.keys(values)) {
      if (!params[form].has(key)) {
        throw fieldError(`Invalid key plugins.${key}`, ['plugins', key]);
      }

      // Without a schema, core would hand any JSON to the plugin unchecked
      if (values[key] !== undefined && !params[form].get(key)?.schema) {
        throw fieldError(`plugins.${key} takes no values`, ['plugins', key]);
      }
    }

    for (const [pluginId, { schema, validate }] of params[form]) {
      if (schema && values[pluginId] !== undefined) {
        // An async refine can throw a ValidationError, which then lands on the plugin's field
        const result = await runPluginStep(pluginId, () => schema.safeParseAsync(values[pluginId]));

        if (!result.success) {
          throw new errors.ValidationError(result.error.issues[0]?.message ?? 'Validation error', {
            errors: result.error.issues.map((issue) => ({
              path: ['plugins', pluginId, ...issue.path.map(String)],
              message: issue.message,
              name: 'ValidationError',
            })),
          });
        }

        values[pluginId] = result.data;
      }

      if (validate) {
        const result = await runPluginStep(pluginId, () =>
          validate({ ...context, values: values[pluginId] })
        );

        if (result !== undefined) {
          throw new Error(
            `admin::form-extensions: the validate step of "${pluginId}" returned a value. Throw a ValidationError to refuse a save`
          );
        }
      }
    }

    return values;
  };

  /**
   * For core's controllers, not plugins. Runs the plugin steps of a core admin form before core
   * checks it: takes `plugins` out of the body, checks the plugin values, then lets plugins change
   * the core values. Core checks the returned `data` as without plugins, then saves it with `save`,
   * which tells plugins the saved id.
   */
  const prepare = async <TBody>(
    form: ExtensibleForm,
    { body, ...context }: FormContext & { body: TBody }
  ) => {
    type TData = Omit<TBody, 'plugins'>;

    // A body that is not an object goes to core's own validation as sent, which refuses it
    if (!isRecord(body)) {
      const saveAsIs: Save = (saveEntity) => saveEntity();

      return { data: body as unknown as TData, save: saveAsIs };
    }

    const { plugins: input, ...data } = body;
    const values = await parseInput(form, input, context);

    let nextData: FormData = data;

    for (const [pluginId, { beforeSave }] of params[form]) {
      if (beforeSave) {
        const current = nextData;
        const result = await runPluginStep(pluginId, () =>
          beforeSave({ ...context, values: values[pluginId], data: current })
        );

        if (!isRecord(result)) {
          throw new Error(
            `admin::form-extensions: the beforeSave step of "${pluginId}" must return the core values as an object`
          );
        }

        nextData = result;
      }
    }

    // Not one transaction with core's save: inside one, the entity manager could no longer retry
    // a deadlock, for example between two admins changing the roles of users who share one
    const save: Save = async (saveEntity, undo) => {
      const entity = await saveEntity();

      if (entity) {
        const failures: Array<{ pluginId: string; error: unknown }> = [];

        for (const [pluginId, { afterSave }] of params[form]) {
          try {
            await afterSave?.({ ...context, values: values[pluginId], entityId: entity.id });
          } catch (error) {
            failures.push({ pluginId, error });
          }
        }

        if (failures.length === 0) {
          return entity;
        }

        // The logger prints the message only, so each plugin's reason goes in it
        for (const { pluginId, error } of failures) {
          strapi.log.error(
            `admin::form-extensions: the afterSave step of "${pluginId}" failed after core saved entity ${entity.id}: ${describeError(error)}`
          );
        }

        let deleted = false;

        if (undo) {
          try {
            await undo(entity as NonNullable<typeof entity>);
            deleted = true;
          } catch (error) {
            strapi.log.error(
              `admin::form-extensions: could not delete entity ${entity.id} after its afterSave failed: ${describeError(error)}`
            );
          }
        }

        // Never a 4xx: every check passed before the save, and on update the entity stays saved
        throw new Error(
          `admin::form-extensions: the afterSave step of ${failures
            .map(({ pluginId }) => `"${pluginId}"`)
            .join(
              ', '
            )} failed after core saved entity ${entity.id}${deleted ? ', which core deleted' : ''}`,
          {
            cause:
              failures.length === 1
                ? failures[0].error
                : new AggregateError(failures.map(({ error }) => error)),
          }
        );
      }

      return entity;
    };

    return { data: nextData as TData, save };
  };

  const readOnlyReasons = Object.fromEntries(FORMS.map((form) => [form, new Map()])) as Record<
    ExtensibleForm,
    Map<string, ReadOnlyReason>
  >;

  /**
   * Lets plugins make some entities of a core admin form read-only, with a reason. Keys are plugin
   * ids. Core shows the reason and refuses changes to those entities.
   */
  const addReadOnlyReasons = (form: ExtensibleForm, options: Record<string, ReadOnlyReason>) => {
    if (!READ_ONLY_FORMS.includes(form)) {
      throw new Error(
        `unstable_addReadOnlyReasons: "${form}" entities cannot be read-only. Use one of: ${READ_ONLY_FORMS.join(', ')}`
      );
    }

    const entries = Object.entries(options);

    // Checks every reason before adding any, so a bad one leaves nothing half registered
    for (const [pluginId, getReason] of entries) {
      if (typeof getReason !== 'function') {
        throw new Error(
          `unstable_addReadOnlyReasons: the reason of "${pluginId}" must be a function`
        );
      }

      if (readOnlyReasons[form].has(pluginId)) {
        throw new Error(
          `unstable_addReadOnlyReasons: a reason of "${pluginId}" has already been added to the ${form} form`
        );
      }
    }

    for (const [pluginId, getReason] of entries) {
      readOnlyReasons[form].set(pluginId, getReason);
    }
  };

  /** The first reason a plugin gives, in the order they were added, or null */
  const getReadOnlyReason = async (
    form: ExtensibleForm,
    entity: { id: Data.ID },
    { user, ability }: ReadOnlyContext
  ) => {
    for (const [pluginId, getReason] of readOnlyReasons[form]) {
      const reason = await getReason({ user, ability, entityId: entity.id });

      if (reason !== null && reason !== undefined && typeof reason !== 'string') {
        throw new Error(
          `unstable_addReadOnlyReasons: the read-only reason of "${pluginId}" must be a string, null or undefined`
        );
      }

      // An empty or blank reason gives the user nothing to read: it counts as no reason
      const trimmedReason = reason?.trim();

      if (trimmedReason) {
        return trimmedReason;
      }
    }

    return null;
  };

  /**
   * For core's controllers, not plugins. Adds `readOnly` and `readOnlyReason` to the entities a
   * plugin makes read-only, and leaves the others as they are.
   */
  const markReadOnly = async <TEntity extends { id: Data.ID }>(
    form: ExtensibleForm,
    entities: TEntity[],
    context: ReadOnlyContext
  ) =>
    Promise.all(
      entities.map(async (entity) => {
        const readOnlyReason = await getReadOnlyReason(form, entity, context);

        return readOnlyReason ? { ...entity, readOnly: true, readOnlyReason } : entity;
      })
    );

  /**
   * For core's controllers, not plugins. Refuses a change to entities a plugin makes read-only,
   * like core refuses to change the Super Admin role.
   */
  const assertNotReadOnly = async (
    form: ExtensibleForm,
    entities: Array<{ id: Data.ID }>,
    context: ReadOnlyContext
  ) => {
    for (const entity of entities) {
      const readOnlyReason = await getReadOnlyReason(form, entity, context);

      if (readOnlyReason) {
        throw new errors.ApplicationError(readOnlyReason, { readOnly: true });
      }
    }
  };

  return {
    unstable_addInputParams: addInputParams,
    unstable_addReadOnlyReasons: addReadOnlyReasons,
    internal_prepare: prepare,
    internal_markReadOnly: markReadOnly,
    internal_assertNotReadOnly: assertNotReadOnly,
  };
};

// What plugins use: the `internal_` methods are for core's controllers only
type FormExtensionsService = Omit<
  ReturnType<typeof formExtensionsService>,
  'internal_prepare' | 'internal_markReadOnly' | 'internal_assertNotReadOnly'
>;

export default formExtensionsService;
export type { ExtensibleForm, FormContext, FormExtensionsService, FormInputParam, ReadOnlyReason };
