import { isEmpty, isObject, constant, identity, cloneDeep } from 'lodash';

import { curry } from '../curry';
import traverseFactory, { type Parent } from './factory';
import { Attribute } from '../types';
import { isMorphToRelationalAttribute } from '../content-types';
import { ValidationError } from '../errors';

const isString = (value: unknown): value is string => typeof value === 'string';

const DEFAULT_QS_ARRAY_LIMIT = 100;

/**
 * Detects objects with consecutive numeric string keys and string values — the shape `qs`
 * produces when indexed array notation exceeds `arrayLimit` (see #25632).
 */
const isQsArrayLimitPopulateObject = (value: unknown): value is Record<string, string> => {
  if (!isObject(value) || Array.isArray(value)) {
    return false;
  }

  const keys = Object.keys(value);

  if (keys.length === 0 || keys.length <= DEFAULT_QS_ARRAY_LIMIT) {
    return false;
  }

  const hasConsecutiveNumericKeys = keys.every((key, index) => key === String(index));

  if (!hasConsecutiveNumericKeys) {
    return false;
  }

  return Object.values(value).every((entry) => typeof entry === 'string');
};

const throwQsArrayLimitPopulateError = (entryCount: number) => {
  throw new ValidationError(
    `Too many populate entries (${entryCount}). The maximum number of populate entries when using array notation is ${DEFAULT_QS_ARRAY_LIMIT}. ` +
      'Consider using object notation (populate[field]=true), nested population, or reducing the number of fields.'
  );
};

const isKeyword = (keyword: string) => {
  return ({ key, attribute }: { key: string; attribute: Attribute }) => {
    return !attribute && keyword === key;
  };
};

type KeyContext = { key: string; attribute?: Attribute; parent?: Parent };

/**
 * Below a relation, media, component or `on` fragment (`parent.attribute` is set), the keys of a
 * populate value are query keywords, even when the schema also has an attribute of the same
 * name. Elsewhere, a key that names an attribute is that attribute.
 */
const isKeywordPosition = ({ attribute, parent }: Omit<KeyContext, 'key'>) =>
  !attribute || !!parent?.attribute;

/**
 * A nested `populate`. Unlike `isKeyword`, this also matches in a keyword position when the
 * schema has an attribute named `populate`: the value is still walked as a nested populate of
 * the schema, not as that attribute, so every visitor checks it against the right schema.
 */
const isPopulateKeyword = (ctx: KeyContext) => ctx.key === 'populate' && isKeywordPosition(ctx);

const isWildcard = (value: unknown): value is '*' => value === '*';

const isPopulateString = (value: unknown): value is string => {
  return isString(value) && !isWildcard(value);
};

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isString);

const isObj = (value: unknown): value is Record<string, unknown> => isObject(value);

const populate = traverseFactory()
  .intercept(isPopulateString, async (visitor, options, populate, { recurse }) => {
    /**
     * Ensure the populate clause its in the extended format ( { populate: { ... } }, and not just a string)
     * This gives a consistent structure to track the "parent" node of each nested populate clause
     */
    const populateObject = pathsToObjectPopulate([populate]);
    const traversedPopulate = (await recurse(visitor, options, populateObject)) as PopulateObject;
    const paths = objectPopulateToPaths(traversedPopulate);

    // Dot notation cannot represent polymorphic `on` fragments. Keep the object form
    // when a visitor adds one, rather than trying to serialize it as nested `populate`.
    return paths ? paths[0] : traversedPopulate;
  })
  // Array of strings ['foo', 'bar.baz'] => traverse as one object, then serialize when possible
  .intercept(isStringArray, async (visitor, options, populate, { recurse }) => {
    const populateObject = pathsToObjectPopulate(populate);
    const traversedPopulate = (await recurse(visitor, options, populateObject)) as PopulateObject;
    const paths = objectPopulateToPaths(traversedPopulate, new Set(populate));

    // A string array cannot hold polymorphic `on` fragments. Return the sanitized object
    // as a whole when one is present, so consumers receive a valid populate representation.
    return paths ?? traversedPopulate;
  })
  .intercept(isQsArrayLimitPopulateObject, async (_visitor, _options, populate) => {
    throwQsArrayLimitPopulateError(Object.keys(populate).length);
  })
  // for wildcard, generate custom utilities to modify the values
  .parse(isWildcard, () => ({
    /**
     * Since value is '*', we don't need to transform it
     */
    transform: identity,

    /**
     * '*' isn't a key/value structure, so regardless
     *  of the given key, it returns the data ('*')
     */
    get: (_key, data) => data,

    /**
     * '*' isn't a key/value structure, so regardless
     * of the given `key`, use `value` as the new `data`
     */
    set: (_key, value) => value,

    /**
     * '*' isn't a key/value structure, but we need to simulate at least one to enable
     * the data traversal. We're using '' since it represents a falsy string value
     */
    keys: constant(['']),

    /**
     * Removing '*' means setting it to undefined, regardless of the given key
     */
    remove: constant(undefined),
  }))

  // Parse string values
  .parse(isString, () => {
    const tokenize = (value: string) => value.split('.');
    const recompose = (parts: string[]) => parts.join('.');

    return {
      transform: (value) => value.trim(),

      remove(key, data) {
        const [root] = tokenize(data);

        return root === key ? undefined : data;
      },

      set(key, value, data) {
        const [root] = tokenize(data);

        if (root !== key) {
          return data;
        }

        return value == null || isEmpty(value) ? root : `${root}.${value}`;
      },

      keys(data) {
        const v = tokenize(data)[0];
        return v ? [v] : [];
      },

      get(key, data) {
        const [root, ...rest] = tokenize(data);

        return key === root ? recompose(rest) : undefined;
      },
    };
  })
  // Parse object values
  .parse(isObj, () => ({
    // Copied once, where the traversal is handed the caller's populate, rather than at every
    // nested level: a deep copy at every level cost the size of the populate times its depth.
    clone: cloneDeep,
    transform: identity,

    remove(key, data) {
      // oxlint-disable-next-line no-unused-vars
      const { [key]: ignored, ...rest } = data;

      return rest;
    },

    set(key, value, data) {
      return { ...data, [key]: value };
    },

    keys(data) {
      return Object.keys(data);
    },

    get(key, data) {
      return data[key];
    },
  }))
  .ignore(({ key, attribute, parent }) => {
    // We don't want to recurse using traversePopulate for query keywords.
    // Instead, the visitors handle them with the appropriate traversal (sort, filters, etc.).
    //
    // When a keyword name (e.g. 'filters') also exists as an attribute in the schema,
    // we still treat it as a keyword if we're inside a nested populate context
    // (parent is an attribute). This prevents the traverse from recursing into
    // component/relation attributes named 'filters' with query filter data,
    // which would cause "Invalid key" validation errors (issue #21338).
    //
    // The attribute can still be populated explicitly via `populate: { filters: true }`.
    return ['sort', 'filters', 'fields'].includes(key) && isKeywordPosition({ attribute, parent });
  })
  .on(
    // Handle recursion on populate."populate"
    isPopulateKeyword,
    async ({ key, visitor, path, value, schema, getModel }, { set, recurse }) => {
      // No `attribute`: the keys of the nested populate are attributes of `schema` again, even
      // when `schema` has an attribute named `populate`.
      const parent: Parent = { key, path, schema };

      const newValue = await recurse(visitor, { schema, path, getModel, parent }, value);

      set(key, newValue);
    }
  )
  .on(
    isKeyword('on'),
    async ({ key, visitor, path, value, getModel, parent }, { set, recurse }) => {
      const newOn: Record<string, unknown> = {};

      if (!isObj(value)) {
        return;
      }

      for (const [uid, subPopulate] of Object.entries(value)) {
        const model = getModel(uid);
        const newPath = { ...path, raw: `${path.raw}[${uid}]` };

        newOn[uid] = await recurse(
          visitor,
          { schema: model, path: newPath, getModel, parent },
          subPopulate
        );
      }

      set(key, newOn);
    }
  )
  // Handle populate on relation
  .onRelation(
    async (
      { key, value, attribute, visitor, path, schema, getModel, parent: keyParent },
      { set, recurse }
    ) => {
      // A `populate` attribute in a keyword position is walked by `isPopulateKeyword` instead.
      if (value == null || isPopulateKeyword({ key, attribute, parent: keyParent })) {
        return;
      }

      const parent: Parent = { key, path, schema, attribute };

      if (isMorphToRelationalAttribute(attribute)) {
        // Don't traverse values that cannot be parsed
        if (!isObject(value) || !('on' in value && isObject(value?.on))) {
          return;
        }

        // If there is a populate fragment defined, traverse it
        const newValue = await recurse(
          visitor,
          { schema, path, getModel, parent },
          { on: value?.on }
        );

        set(key, { ...value, ...(newValue as Record<string, unknown>) });

        return;
      }

      const targetSchemaUID = attribute.target;
      const targetSchema = getModel(targetSchemaUID!);

      const newValue = await recurse(
        visitor,
        { schema: targetSchema, path, getModel, parent },
        value
      );

      set(key, newValue);
    }
  )
  // Handle populate on media
  .onMedia(
    async (
      { key, path, schema, attribute, visitor, value, getModel, parent: keyParent },
      { recurse, set }
    ) => {
      if (value == null || isPopulateKeyword({ key, attribute, parent: keyParent })) {
        return;
      }

      const parent: Parent = { key, path, schema, attribute };

      const targetSchemaUID = 'plugin::upload.file';
      const targetSchema = getModel(targetSchemaUID);

      const newValue = await recurse(
        visitor,
        { schema: targetSchema, path, getModel, parent },
        value
      );

      set(key, newValue);
    }
  )
  // Handle populate on components
  .onComponent(
    async (
      { key, value, schema, visitor, path, attribute, getModel, parent: keyParent },
      { recurse, set }
    ) => {
      if (value == null || isPopulateKeyword({ key, attribute, parent: keyParent })) {
        return;
      }

      const parent: Parent = { key, path, schema, attribute };

      const targetSchema = getModel(attribute.component);

      const newValue = await recurse(
        visitor,
        { schema: targetSchema, path, getModel, parent },
        value
      );

      set(key, newValue);
    }
  )
  // Handle populate on dynamic zones
  .onDynamicZone(
    async (
      { key, value, schema, visitor, path, attribute, getModel, parent: keyParent },
      { set, recurse }
    ) => {
      if (
        value == null ||
        !isObject(value) ||
        isPopulateKeyword({ key, attribute, parent: keyParent })
      ) {
        return;
      }

      const parent: Parent = { key, path, schema, attribute };

      // Handle fragment syntax
      if ('on' in value && value.on) {
        const newOn = await recurse(visitor, { schema, path, getModel, parent }, { on: value.on });

        set(key, newOn);
      }
    }
  );

export default curry(populate.traverse);

type PopulateObject = {
  [key: string]: true | { populate: PopulateObject };
};

/**
 * @param requestedPaths Paths the caller listed on their own. They are kept next to their nested
 * paths, so ['rel.author', 'rel'] serializes to ['rel', 'rel.author']. A later pass that removes
 * every nested key (e.g. a relation the caller can't read) still populates `rel` like ['rel'].
 */
const objectPopulateToPaths = (
  input: PopulateObject,
  requestedPaths: ReadonlySet<string> = new Set()
): string[] | undefined => {
  const paths: string[] = [];

  function traverse(currentObj: PopulateObject, parentPath: string): boolean {
    for (const [key, value] of Object.entries(currentObj)) {
      const currentPath = parentPath ? `${parentPath}.${key}` : key;
      if (value === true) {
        paths.push(currentPath);
      } else {
        const nestedPopulate = (value as { populate?: PopulateObject }).populate;

        if (nestedPopulate && requestedPaths.has(currentPath)) {
          paths.push(currentPath);

          if (isEmpty(nestedPopulate)) {
            continue;
          }
        }

        if (!nestedPopulate || !traverse(nestedPopulate, currentPath)) {
          return false;
        }
      }
    }

    return true;
  }

  if (!traverse(input, '')) {
    return undefined;
  }

  return paths;
};

const pathsToObjectPopulate = (input: string[]): PopulateObject => {
  const result: PopulateObject = {};

  function traverse(object: PopulateObject, keys: string[]): void {
    const [first, ...rest] = keys;
    if (rest.length === 0) {
      // A bare path must not replace a nested populate already built for the same key,
      // so ['rel.media', 'rel'] populates the same thing as ['rel', 'rel.media'].
      // Own keys only: attribute names such as `constructor` exist on Object.prototype.
      if (!Object.hasOwn(object, first)) {
        object[first] = true;
      }
    } else {
      if (!Object.hasOwn(object, first) || typeof object[first] === 'boolean') {
        object[first] = { populate: {} };
      }
      traverse((object[first] as { populate: PopulateObject }).populate, rest);
    }
  }

  input.forEach((clause) => traverse(result, clause.split('.')));

  return result;
};
