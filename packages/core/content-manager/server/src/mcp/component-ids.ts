import { errors } from '@strapi/utils';
import type { Core, Schema, UID } from '@strapi/types';

import { getComponentSchema } from './component-registry';

type AttributeMap = Record<string, Schema.Attribute.AnyAttribute>;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Returns the path of the first component object in `data` that carries an `id`, or `null`.
 *
 * Walks single and repeatable components and dynamic-zone entries, recursing into the
 * components they contain, so a nested `{ id }` is found as well as a top-level one.
 */
const findComponentId = (
  strapi: Core.Strapi,
  attributes: AttributeMap,
  data: Record<string, unknown>,
  path: string[]
): string[] | null => {
  for (const [key, attr] of Object.entries(attributes)) {
    const value = data[key];

    if (value === undefined || value === null) {
      continue;
    }

    if (attr.type !== 'component' && attr.type !== 'dynamiczone') {
      continue;
    }

    const entries = Array.isArray(value) ? value : [value];

    for (const [index, entry] of entries.entries()) {
      if (!isPlainObject(entry)) {
        continue;
      }

      const entryPath = Array.isArray(value) ? [...path, key, String(index)] : [...path, key];

      if (entry.id !== undefined) {
        return [...entryPath, 'id'];
      }

      // `__component` comes from the request (dynamic-zone entries are untyped), so the lookup
      // must not resolve `Object.prototype` members such as "constructor" (`getComponentSchema`).
      // An unknown component is left to the entity validator, which rejects it.
      const componentUid: unknown = attr.type === 'component' ? attr.component : entry.__component;
      const component = getComponentSchema(strapi, componentUid);

      if (component !== undefined) {
        const nested = findComponentId(
          strapi,
          component.attributes as AttributeMap,
          entry,
          entryPath
        );

        if (nested !== null) {
          return nested;
        }
      }
    }
  }

  return null;
};

/**
 * Rejects component ids in a write that creates a new document version.
 *
 * A component `id` names a row of an existing version: on update, `updateOrCreateComponent`
 * patches that row in place. When `update_*` targets a locale that does not exist yet, or
 * `write_*` creates its single type, there is no such row. The Document Service creates the
 * version through `createComponent`, which drops the `id` and inserts the object's other
 * fields, so `{ id }` alone becomes an empty component. On a shared (non-localized) component,
 * i18n then copies that empty row to every other locale of the document.
 *
 * The input schema cannot tell the two cases apart (it is resolved per tool, before the
 * request), so the handler checks once it knows that the write creates.
 */
export const assertNoComponentIdsOnCreate = (
  strapi: Core.Strapi,
  uid: UID.ContentType,
  data: unknown
): void => {
  if (!isPlainObject(data)) {
    return;
  }

  const attributes = (strapi.getModel(uid)?.attributes ?? {}) as AttributeMap;
  const path = findComponentId(strapi, attributes, data, ['data']);

  if (path !== null) {
    throw new errors.ValidationError(
      `${path.join('.')}: this write creates a new version (a new locale, or the single ` +
        'type\'s first write), so no component row has that "id". Send the component ' +
        'without "id" to create it from its fields, or leave the field out.'
    );
  }
};
