import type {
  DocumentMetadata,
  ProhibitedCloningField,
} from '../../../shared/contracts/collection-types';
import type { Document } from '../hooks/useDocument';
import type { Schema } from '@strapi/types';

type Attributes = Record<string, Schema.Attribute.AnyAttribute>;
type ComponentSchemas = Record<string, { attributes: Attributes; info: { displayName: string } }>;

/**
 * Fields that a duplicate can't copy as they are: unique values, and relations that would move
 * from the entry to its duplicate. Mirrors `getProhibitedCloningFields` on the server, which
 * only gets the visible attributes the admin gets too.
 */
const getProhibitedCloningFields = (
  attributes: Attributes,
  components: ComponentSchemas,
  pathPrefix: string[] = []
): ProhibitedCloningField[] =>
  Object.entries(attributes).flatMap(([name, attribute]): ProhibitedCloningField[] => {
    const path = [...pathPrefix, name];

    switch (attribute.type) {
      case 'relation': {
        const isMovedByCloning =
          ['oneToOne', 'oneToMany'].includes(attribute.relation) &&
          (('mappedBy' in attribute && attribute.mappedBy != null) ||
            ('inversedBy' in attribute && attribute.inversedBy != null));

        return isMovedByCloning ? [[path, 'relation']] : [];
      }
      case 'component':
        return getProhibitedCloningFields(
          components[attribute.component]?.attributes ?? {},
          components,
          path
        );
      case 'dynamiczone':
        return attribute.components.flatMap((uid) =>
          getProhibitedCloningFields(components[uid]?.attributes ?? {}, components, [
            ...path,
            components[uid]?.info.displayName ?? uid,
          ])
        );
      case 'uid':
        return [[path, 'unique']];
      default:
        return 'unique' in attribute && attribute.unique ? [[path, 'unique']] : [];
    }
  });

/**
 * The locales a document exists in, the one shown first.
 */
const getDocumentLocales = (document?: Document, meta?: DocumentMetadata): string[] => {
  if (typeof document?.locale !== 'string') {
    return [];
  }

  // The list view sends the other locales of a row as `localizations`
  const otherLocales: unknown = meta?.availableLocales ?? document.localizations;
  const otherLocaleCodes = Array.isArray(otherLocales)
    ? otherLocales.flatMap((other) =>
        typeof other?.locale === 'string' ? [other.locale as string] : []
      )
    : [];

  return Array.from(new Set([document.locale, ...otherLocaleCodes]));
};

export { getDocumentLocales, getProhibitedCloningFields };
