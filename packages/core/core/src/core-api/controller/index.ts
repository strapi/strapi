import { get } from 'lodash';
import type Koa from 'koa';
import { contentTypes as contentTypeUtils } from '@strapi/utils';
import type { Core, Struct } from '@strapi/types';

import { transformResponse } from './transform';
import { createSingleTypeController } from './single-type';
import { createCollectionTypeController } from './collection-type';
import requestCtx from '../../services/request-context';

const isSingleType = (
  contentType: Struct.ContentTypeSchema
): contentType is Struct.SingleTypeSchema => contentTypeUtils.isSingleType(contentType);

/**
 * The `update` and `delete` actions this module made, by function: the ones that check the stored
 * entry themselves (`permissions.write`). A project's override is another function, so it isn't one,
 * even when it calls the core action.
 */
const coreWriteActions = new WeakSet<object>();

/** Whether the action is a core controller's own `update` or `delete`, not overridden */
export const isCoreWriteAction = (action: unknown): boolean =>
  typeof action === 'function' && coreWriteActions.has(action);

const getAuthFromKoaContext = (ctx: Koa.Context) => get(ctx, 'state.auth') ?? {};

/**
 * The data action a route runs: the text after the last `.` of its handler, so
 * `api::note.note.findOne` gives `findOne` and `plugin::end-users.me.find` gives `find`. Undefined
 * for a handler that is a function.
 */
export const getRouteAction = (route: unknown): string | undefined => {
  const handler = (route as { handler?: unknown } | null | undefined)?.handler;

  if (typeof handler !== 'string') {
    return undefined;
  }

  const action = handler.slice(handler.lastIndexOf('.') + 1);

  return action === '' ? undefined : action;
};

/**
 * The locale the request writes, as the input rules need it to ask about the entry an update
 * writes. A `locale` that is not one string (a list) is `'*'`: several. An absent one is left out,
 * which is the Document Service's default.
 */
const getRequestLocale = (ctx: Koa.Context): { locale?: string } => {
  const { locale } = (ctx.query ?? {}) as Record<string, unknown>;

  if (locale === undefined) {
    return {};
  }

  return { locale: typeof locale === 'string' && locale !== '' ? locale : '*' };
};

/** Build options for contentAPI.sanitize/validate from the request context (auth, route, action, strictParams, locale). */
export const getContentAPIOptions = (ctx: Koa.Context) => {
  const auth = getAuthFromKoaContext(ctx);
  const route = ctx.state?.route;
  const action = getRouteAction(route);
  const options: {
    auth: unknown;
    strictParams?: boolean;
    route?: typeof route;
    action?: string;
    locale?: string;
  } = { auth, route, ...getRequestLocale(ctx) };
  if (action !== undefined) {
    options.action = action;
  }
  const apiStrictParams = strapi.config.get('api.rest.strictParams');
  if (typeof apiStrictParams === 'boolean') {
    options.strictParams = apiStrictParams;
  }
  return options;
};

/**
 * {@link getContentAPIOptions} for the input steps. A write routed as `update` that creates an entry
 * (a single type's first document, a new locale of a document) says so with `creates`, and the create
 * stamp applies to it too.
 */
export const getInputOptions = (ctx: Koa.Context) => {
  const options: ReturnType<typeof getContentAPIOptions> & {
    creates?: boolean;
    documentId?: string;
  } = getContentAPIOptions(ctx);

  if (ctx.state?.createsEntry === true) {
    options.creates = true;
  }

  // The core handler that runs, when it set one: a custom-named route calling the core `create` or
  // `update` writes as that action (the owner stamp, the body-owner refusal, the locks)
  const inputAction = ctx.state?.inputAction;

  if (inputAction === 'create' || inputAction === 'update') {
    options.action = inputAction;
  }

  // The entry an update writes, so its body is held to that entry's fields
  const documentId = (ctx.params as { id?: unknown } | undefined)?.id;

  if (typeof documentId === 'string' && documentId !== '') {
    options.documentId = documentId;
  }

  return options;
};

function createController<T extends Struct.SingleTypeSchema | Struct.CollectionTypeSchema>(opts: {
  contentType: T;
}): T extends Struct.SingleTypeSchema
  ? Core.CoreAPI.Controller.SingleType
  : Core.CoreAPI.Controller.CollectionType;
function createController({
  contentType,
}: {
  contentType: Struct.SingleTypeSchema | Struct.CollectionTypeSchema;
}) {
  // TODO: replace with Base class + SingleType and CollectionType classes

  const proto: Core.CoreAPI.Controller.Base = {
    transformResponse(data, meta) {
      const ctx = requestCtx.get();
      return transformResponse(data, meta, {
        contentType,
        useJsonAPIFormat: ctx?.headers?.['strapi-response-format'] === 'v4',
        encodeSourceMaps: ctx?.headers?.['strapi-encode-source-maps'] === 'true',
      });
    },

    async sanitizeOutput(data, ctx) {
      const auth = getAuthFromKoaContext(ctx);
      const action = getRouteAction(ctx.state?.route);

      return strapi.contentAPI.sanitize.output(data, contentType, {
        auth,
        ...(action === undefined ? {} : { action }),
      });
    },

    async sanitizeInput(data, ctx) {
      return strapi.contentAPI.sanitize.input(data, contentType, getInputOptions(ctx));
    },

    async sanitizeQuery(ctx) {
      return strapi.contentAPI.sanitize.query(ctx.query, contentType, getContentAPIOptions(ctx));
    },

    async validateQuery(ctx) {
      return strapi.contentAPI.validate.query(ctx.query, contentType, getContentAPIOptions(ctx));
    },

    async validateInput(data, ctx) {
      return strapi.contentAPI.validate.input(data, contentType, getInputOptions(ctx));
    },
  };

  let ctrl;

  if (isSingleType(contentType)) {
    ctrl = createSingleTypeController({ contentType });
  } else {
    ctrl = createCollectionTypeController({ contentType });
  }

  for (const name of ['update', 'delete'] as const) {
    const action = (ctrl as Record<string, unknown>)[name];

    if (typeof action === 'function') {
      coreWriteActions.add(action);
    }
  }

  return Object.assign(Object.create(proto), ctrl);
}

export { createController };
