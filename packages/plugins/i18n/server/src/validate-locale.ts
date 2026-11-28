import type { Modules } from '@strapi/types';
import { errors } from '@strapi/utils';
import { getService } from './utils';

type Middleware = Modules.Documents.Middleware.Middleware;

// Actions that can write an entry in the locale given in the params
const LOCALE_WRITE_ACTIONS = ['create', 'update'];

/**
 * Rejects Document Service writes to a locale that isn't configured.
 *
 * The Content Manager checks the locale in a router middleware, but the Content API,
 * GraphQL and other Document Service callers would otherwise create entries in any locale.
 */
export const validateLocaleMiddleware: Middleware = async (context, next) => {
  if (!LOCALE_WRITE_ACTIONS.includes(context.action)) {
    return next();
  }

  if (!getService('content-types').isLocalizedContentType(context.contentType)) {
    return next();
  }

  const locale = 'locale' in context.params ? context.params.locale : undefined;

  // A missing locale falls back to the default locale, and the Document Service
  // rejects values that aren't a single locale code
  if (typeof locale !== 'string' || locale === '' || locale === '*') {
    return next();
  }

  const existingLocale = await getService('locales').findByCode(locale);

  if (!existingLocale) {
    throw new errors.ValidationError("This locale doesn't exist");
  }

  return next();
};
