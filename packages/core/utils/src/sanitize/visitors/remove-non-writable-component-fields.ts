import type { Visitor } from '../../traverse/factory';

/**
 * Removes attributes marked `writable: false` in a component schema, so it also applies to
 * repeatable components, nested components and dynamic zone entries.
 * Root attributes are handled with `getNonWritableAttributes` and `removeRestrictedFields`.
 */
const visitor: Visitor = ({ schema, key, attribute }, { remove }) => {
  if (schema.modelType === 'component' && attribute?.writable === false) {
    remove(key);
  }
};

export default visitor;
