import type { UID } from '@strapi/types';

/**
 * Returns the locale to filter rows on, or undefined when the content type is not localized.
 *
 * Rows of a non-localized content type have `locale: null`, so filtering them on a requested
 * locale (e.g. `?locale=en`) matches nothing. The locale is only meaningful for localized types.
 */
export const getLocaleFilter = <T>(model: UID.ContentType, locale: T): T | undefined => {
  const contentType = strapi.contentTypes[model];

  if (!contentType || !strapi.localization.isLocalizedContentType(contentType)) {
    return undefined;
  }

  return locale;
};
