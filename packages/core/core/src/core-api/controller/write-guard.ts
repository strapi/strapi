import { isObject } from 'lodash';
import { errors } from '@strapi/utils';
import type { Modules, Struct, UID } from '@strapi/types';
import type Koa from 'koa';

type Locale = string | string[] | undefined;
type Params = Record<string, unknown>;

type WriteStep = Modules.ContentAPI.WriteStep;

const queryOf = (ctx: Koa.Context) => (ctx.query ?? {}) as Record<string, unknown>;

/** The `locale` of the request as it came: a list and `'*'` name several locales to check */
export const localeOf = (ctx: Koa.Context) => queryOf(ctx).locale as Locale;

/** What the core controllers hand `permissions.write` besides the options a custom caller gives it */
interface RestWrite {
  action: 'create' | 'update' | 'delete';
  /** The entry an update or delete of a collection type writes */
  documentId?: string;
  prepareQuery: (step: WriteStep) => Promise<unknown>;
  prepareInput?: (step: WriteStep) => Promise<unknown>;
}

/**
 * The write helpers of the core controllers, for one content type. The checks of a write (the
 * create permission, the status, the stored entry, the data written, the publish) are
 * `strapi.contentAPI.permissions.write`'s: a controller gives it the request's own query and input
 * validation, which it runs at the points the checks need them, and the core service to write with.
 * It does nothing more for a caller whose ability is not subject-aware (API tokens, Users &
 * Permissions), so those callers get exactly what they get without it.
 */
export const createWriteGuard = (contentType: Struct.ContentTypeSchema) => {
  const uid = contentType.uid as UID.ContentType;
  const isSingle = contentType.kind === 'singleType';

  const authOf = (ctx: Koa.Context) => ctx.state?.auth;

  const isSubjectAware = (ctx: Koa.Context) =>
    strapi.contentAPI.permissions.isSubjectAware(authOf(ctx));

  /**
   * The core service of the type, looked up per call: projects override it. A single type is
   * written by `createOrUpdate` and read by `find`, and has no id to give.
   */
  const writer: Modules.ContentAPI.Writer = {
    create: (params) => strapi.service(uid as UID.Service).create(params),
    update: (documentId, params) =>
      isSingle
        ? strapi.service(uid as UID.Service).createOrUpdate(params)
        : strapi.service(uid as UID.Service).update(documentId, params),
    delete: (documentId, params) =>
      isSingle
        ? strapi.service(uid as UID.Service).delete(params)
        : strapi.service(uid as UID.Service).delete(documentId, params),
    read: (documentId, params) =>
      isSingle
        ? strapi.service(uid as UID.Service).find(params)
        : strapi.service(uid as UID.Service).findOne(documentId, params),
  };

  /**
   * Puts the status the write resolved to in the query's `status`, which every later step reads: it
   * runs before `validateQuery` and `sanitizeQuery`, so the drafts gate sees a write that is a draft
   * as one (a related type's drafts are not populated unchecked for it). Left as it came when
   * nothing changed: a caller that is not subject-aware sends its own query.
   */
  const putStatusInQuery = (ctx: Koa.Context, step: WriteStep) => {
    const query = queryOf(ctx);

    if (step.action !== 'delete' && step.status !== query.status) {
      query.status = step.status;
    }
  };

  /**
   * The write the core controllers make, through `permissions.write`. The status the caller asked
   * for goes in as it came, and the controller's hooks validate the query and the input.
   */
  const write = (ctx: Koa.Context, options: RestWrite): Promise<unknown> =>
    (
      strapi.contentAPI.permissions.write as unknown as (
        auth: unknown,
        uid: UID.ContentType,
        options: Record<string, unknown>
      ) => Promise<unknown>
    )(authOf(ctx), uid, {
      ...options,
      locale: localeOf(ctx),
      status: queryOf(ctx).status,
      writer,
    });

  /**
   * The write takes the create path, so the create stamp applies (the owner is set to the caller).
   * The input steps read it from the context, where a controller that overrides them still finds it.
   */
  const markCreates = (ctx: Koa.Context) => {
    ctx.state ??= {};
    ctx.state.createsEntry = true;
  };

  /**
   * The core handler that runs (`create` or `update`), for the input steps: the owner stamp, the
   * refusal of an owner in the body and the locks key off it, not off the route's handler name, so
   * a custom-named route calling the core `create` or `update` gets them as well. Subject-aware
   * callers only: registered sanitizers of API tokens and Users & Permissions see the route's
   * action, as they do today.
   */
  const markInputAction = (ctx: Koa.Context, action: 'create' | 'update') => {
    if (!isSubjectAware(ctx)) {
      return;
    }

    ctx.state ??= {};
    ctx.state.inputAction = action;
  };

  /** The body's `data`, which must be an object */
  const bodyData = (ctx: Koa.Context): Params => {
    const { body = {} as any } = ctx.request as any;

    if (!isObject(body.data)) {
      throw new errors.ValidationError('Missing "data" payload in the request body');
    }

    return body.data as Params;
  };

  return {
    isSubjectAware,
    write,
    putStatusInQuery,
    markCreates,
    markInputAction,
    bodyData,
  };
};
