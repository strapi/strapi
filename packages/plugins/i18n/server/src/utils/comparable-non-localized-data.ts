import type { Schema, Struct, UID } from '@strapi/types';

type Model = Struct.ComponentSchema | Struct.ContentTypeSchema;
type GetModel = (uid: UID.Schema) => Model | undefined;

const SAME_AS_ENTRY_LOCALE = Symbol('same-as-entry-locale');

const toRelationIdentity = (value: unknown, entryLocale?: string | null) => {
  if (typeof value !== 'object' || value === null) {
    return value;
  }

  const { id, documentId, locale, __type } = value as Record<string, unknown>;
  const comparableLocale = entryLocale && locale === entryLocale ? SAME_AS_ENTRY_LOCALE : locale;
  const identity = documentId === undefined ? { id } : { documentId, locale: comparableLocale };

  return __type === undefined ? identity : { ...identity, __type };
};

const toComparableEntry = (
  model: Model | undefined,
  entry: unknown,
  getModel: GetModel,
  entryLocale?: string | null
): unknown => {
  if (!model || typeof entry !== 'object' || entry === null) {
    return entry;
  }

  const comparable: Record<string, unknown> = { ...(entry as Record<string, unknown>) };

  for (const [name, attribute] of Object.entries(model.attributes) as [
    string,
    Schema.Attribute.AnyAttribute,
  ][]) {
    const value = comparable[name];

    if (value == null) {
      continue;
    }

    if (attribute.type === 'relation') {
      comparable[name] = Array.isArray(value)
        ? value.map((item) => toRelationIdentity(item, entryLocale))
        : toRelationIdentity(value, entryLocale);
    } else if (attribute.type === 'component') {
      const componentModel = getModel(attribute.component);

      comparable[name] = Array.isArray(value)
        ? value.map((instance) =>
            toComparableEntry(componentModel, instance, getModel, entryLocale)
          )
        : toComparableEntry(componentModel, value, getModel, entryLocale);
    } else if (attribute.type === 'dynamiczone' && Array.isArray(value)) {
      comparable[name] = value.map((instance) =>
        toComparableEntry(getModel(instance?.__component), instance, getModel, entryLocale)
      );
    }
  }

  return comparable;
};

/**
 * Returns the non-localized fields with each relation reduced to the document and locale it
 * targets. Publishing and discarding recreate rows, so a relation to the same document and locale
 * can point at a new row id (and timestamps) without any change made by the user. When `entryLocale`
 * is provided, relations targeting the entry's own locale are normalized so comparing a newly
 * created locale against a sibling treats locale-matched relations to the same document as equal.
 */
const toComparableNonLocalizedData = (
  model: Model,
  data: Record<string, unknown>,
  getModel: GetModel,
  entryLocale?: string | null
) => toComparableEntry(model, data, getModel, entryLocale) as Record<string, unknown>;

export { toComparableNonLocalizedData };
