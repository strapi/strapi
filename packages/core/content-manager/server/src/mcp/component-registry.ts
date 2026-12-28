import type { Core, Struct } from '@strapi/types';

/**
 * Looks up a component schema by uid, or returns `undefined`.
 *
 * The uid can come from request data (a dynamic-zone entry's `__component`, which the input
 * schema leaves untyped) or from a schema walk. `strapi.components` is a plain object, so a bare
 * `strapi.components[uid]` with `"constructor"` or `"__proto__"` resolves to an
 * `Object.prototype` member instead of a component, and reading its `attributes` throws. Only
 * own keys that hold an attribute map are treated as components.
 */
export const getComponentSchema = (
  strapi: Core.Strapi,
  uid: unknown
): Struct.ComponentSchema | undefined => {
  if (typeof uid !== 'string') {
    return undefined;
  }

  const components = strapi.components as unknown as Record<string, unknown> | undefined;
  if (components === undefined || components === null || !Object.hasOwn(components, uid)) {
    return undefined;
  }

  const component = components[uid] as Partial<Struct.ComponentSchema> | undefined;
  const attributes = component?.attributes;

  if (typeof attributes !== 'object' || attributes === null || Array.isArray(attributes)) {
    return undefined;
  }

  return component as Struct.ComponentSchema;
};
