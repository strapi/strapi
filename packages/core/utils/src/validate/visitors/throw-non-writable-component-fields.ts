import { throwInvalidKey } from '../utils';
import type { Visitor } from '../../traverse/factory';

/**
 * Throws on attributes marked `writable: false` in a component schema, so it also applies to
 * repeatable components, nested components and dynamic zone entries.
 * Root attributes are handled with `getNonWritableAttributes` and `throwRestrictedFields`.
 */
const visitor: Visitor = ({ schema, key, attribute, path }) => {
  if (schema.modelType === 'component' && attribute?.writable === false) {
    throwInvalidKey({ key, path: path.attribute });
  }
};

export default visitor;
