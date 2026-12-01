import type { Struct, UID } from '@strapi/types';

/**
 * Throws when a dynamic zone references a component that is not registered.
 *
 * A dynamic zone is stored as a polymorphic relation without a target, so the database
 * metadata never checks its components (a `component` attribute fails at that step instead).
 */
export const validateDynamicZoneComponents = (
  schemas: Array<Struct.ContentTypeSchema | Struct.ComponentSchema>,
  components: Record<UID.Component, Struct.ComponentSchema>
) => {
  for (const schema of schemas) {
    for (const [attributeName, attribute] of Object.entries(schema.attributes)) {
      if (attribute.type !== 'dynamiczone') {
        continue;
      }

      // Schemas come from user JSON files, so `components` can be missing or of another type.
      const componentUIDs: unknown = attribute.components;

      if (Array.isArray(componentUIDs) === false) {
        throw new Error(
          `Dynamic zone attribute "${attributeName}" of "${schema.uid}" must list its components in an array`
        );
      }

      for (const componentUID of componentUIDs as unknown[]) {
        if (typeof componentUID !== 'string' || Object.hasOwn(components, componentUID) === false) {
          throw new Error(
            `Dynamic zone attribute "${attributeName}" of "${schema.uid}" references an unknown component: "${String(componentUID)}"`
          );
        }
      }
    }
  }
};
