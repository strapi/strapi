import { cloneDeep, has, isEqual, isUndefined, mapValues, omitBy, pick, pickBy } from 'lodash';
import type { Core, UID, Struct } from '@strapi/types';
import { createContentType, ContentTypeDefinition } from '../domain/content-type';
import { warnLateRegistration } from '../utils/late-registration';
import { areDatabaseModelsBuilt, databaseModelsWindow } from './database-models';
import { addNamespace, hasNamespace } from './namespace';

type ContentTypesInput = Record<string, ContentTypeDefinition>;
type ContentTypeExtendFn = (contentType: Struct.ContentTypeSchema) => Struct.ContentTypeSchema;

const validateKeySameToSingularName = (contentTypes: ContentTypesInput) => {
  for (const ctName of Object.keys(contentTypes)) {
    const contentType = contentTypes[ctName];

    if (ctName !== contentType.schema.info.singularName) {
      throw new Error(
        `The key of the content-type should be the same as its singularName. Found ${ctName} and ${contentType.schema.info.singularName}.`
      );
    }
  }
};

/**
 * The attribute keys that the database reads, from the copy of the models it takes at
 * `db.init` (see `transformAttribute`, `createTable` and `metadata.loadModels` in
 * `@strapi/database`): the column name, type and options, the relation, media and component
 * inputs, and `default`, `searchable` and `unstable_virtual`. A dynamic zone's `components` list
 * is left out: its database model is a `morphToMany` without a target. App-level keys such as
 * `private`, `required`, `unique` or `visible` are left out too: the entity validator and the
 * services read them from the registry at runtime.
 */
export const DATABASE_ATTRIBUTE_KEYS = [
  'type',
  'column',
  'columnType',
  'columnName',
  'relation',
  'target',
  'inversedBy',
  'mappedBy',
  'morphBy',
  'morphColumn',
  'joinTable',
  'joinColumn',
  'owner',
  'useJoinTable',
  'multiple',
  'component',
  'repeatable',
  'default',
  'searchable',
  'unstable_virtual',
];

/**
 * The content type keys that the database reads, from the copy of the models it takes at
 * `db.init` (see `transformContentTypesToModels` and `metadata.loadModels`), apart from `uid`,
 * which cannot change. `lifecycles` is in: the model carries them, so lifecycles set late never
 * run.
 */
export const DATABASE_CONTENT_TYPE_KEYS = [
  'collectionName',
  'modelName',
  'modelType',
  'indexes',
  'foreignKeys',
  'lifecycles',
];

/**
 * Picks the keys, leaving out those set to `undefined`: the database reads them as absent.
 */
const pickDefined = (value: object, keys: string[]) => omitBy(pick(value, keys), isUndefined);

/**
 * The part of a content type that the database reads. It shares nested objects with the content
 * type: snapshot it before an extend can mutate them.
 */
const databaseShapeOf = (contentType: Struct.ContentTypeSchema) => ({
  ...pickDefined(contentType, DATABASE_CONTENT_TYPE_KEYS),
  draftAndPublish: contentType.options?.draftAndPublish === true,
  attributes: mapValues(contentType.attributes, (attribute) =>
    pickDefined(attribute, DATABASE_ATTRIBUTE_KEYS)
  ),
});

const contentTypesRegistry = (strapi: Core.Strapi) => {
  const contentTypes: Record<string, Struct.ContentTypeSchema> = {};
  // Content types added after the database models were built: the database never had them, so
  // the add warning already covers a later extend
  const lateAddedUids = new Set<string>();

  return {
    /**
     * Returns this list of registered contentTypes uids
     */
    keys() {
      return Object.keys(contentTypes);
    },

    /**
     * Returns the instance of a contentType. Instantiate the contentType if not already done
     */
    get(uid: UID.ContentType) {
      return contentTypes[uid];
    },

    /**
     * Returns a map with all the contentTypes in a namespace
     */
    getAll(namespace: string) {
      return pickBy(contentTypes, (_, uid) => hasNamespace(uid, namespace));
    },

    /**
     * Registers a contentType
     */
    set(uid: UID.ContentType, contentType: Struct.ContentTypeSchema) {
      contentTypes[uid] = contentType;
      return this;
    },

    /**
     * Registers a map of contentTypes for a specific namespace
     */
    add(namespace: string, newContentTypes: ContentTypesInput) {
      validateKeySameToSingularName(newContentTypes);

      for (const rawCtName of Object.keys(newContentTypes)) {
        const uid = addNamespace(rawCtName, namespace);

        if (has(contentTypes, uid)) {
          throw new Error(`Content-type ${uid} has already been registered.`);
        }

        contentTypes[uid] = createContentType(uid, newContentTypes[rawCtName]);

        if (areDatabaseModelsBuilt(strapi) === true) {
          lateAddedUids.add(uid);
          warnLateRegistration(strapi, {
            ...databaseModelsWindow,
            surface: 'content-types',
            key: uid,
            subject: `Content type "${uid}"`,
            effect: `the registry lists it, but the database does not know it, so Strapi creates no table for it and its queries throw "Model ${uid} not found"`,
          });
        }
      }
    },

    /**
     * Wraps a contentType to extend it
     */
    extend(ctUID: UID.ContentType, extendFn: ContentTypeExtendFn) {
      const currentContentType = this.get(ctUID);

      if (!currentContentType) {
        throw new Error(`Content-Type ${ctUID} doesn't exist`);
      }

      // Only a late extend in development can warn: skip the snapshot everywhere else
      const canWarn =
        areDatabaseModelsBuilt(strapi) === true &&
        lateAddedUids.has(ctUID) === false &&
        strapi.config.get('environment') === 'development';
      const shapeBefore =
        canWarn === true ? cloneDeep(databaseShapeOf(currentContentType)) : undefined;

      extendFn(currentContentType);

      if (
        shapeBefore !== undefined &&
        isEqual(databaseShapeOf(currentContentType), shapeBefore) === false
      ) {
        warnLateRegistration(strapi, {
          ...databaseModelsWindow,
          surface: 'content-types.extend',
          key: ctUID,
          subject: `Database model change made by contentTypes.extend("${ctUID}")`,
          effect:
            'the registry has the changed schema, but the database keeps the model it took at init, so none of the change reaches its tables, columns, indexes, foreign keys, defaults or search',
        });
      }

      return this;
    },
  };
};

export default contentTypesRegistry;
