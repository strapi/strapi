import { contentTypes as contentTypesUtils } from '@strapi/utils';
import type { Schema, UID } from '@strapi/types';

const { constants, hasDraftAndPublish } = contentTypesUtils;

/**
 * Attributes that Strapi or the i18n plugin add to a model. The user did not
 * create them, so the snapshot leaves them out of the field counts.
 */
const SYSTEM_ATTRIBUTES = new Set<string>([
  constants.ID_ATTRIBUTE,
  constants.DOC_ID_ATTRIBUTE,
  constants.CREATED_AT_ATTRIBUTE,
  constants.UPDATED_AT_ATTRIBUTE,
  constants.PUBLISHED_AT_ATTRIBUTE,
  constants.FIRST_PUBLISHED_AT_ATTRIBUTE,
  constants.CREATED_BY_ATTRIBUTE,
  constants.UPDATED_BY_ATTRIBUTE,
  'locale',
  'localizations',
]);

const isLocalized = (modelOrAttribute: unknown) => {
  const pluginOptions = (modelOrAttribute as { pluginOptions?: Record<string, unknown> })
    ?.pluginOptions;
  const i18n = pluginOptions?.i18n as { localized?: unknown } | undefined;

  return i18n?.localized === true;
};

/**
 * Matches `isLocalizedAttribute` of the i18n plugin: on a localized content
 * type, relation and UID fields are always localized, other fields only with
 * the option.
 */
const isLocalizedAttribute = (attribute: Schema.Attribute.AnyAttribute) =>
  isLocalized(attribute) || attribute.type === 'relation' || attribute.type === 'uid';

const getUserAttributes = (model: Schema.ContentType | Schema.Component) =>
  Object.entries(model.attributes ?? {})
    .filter(([name]) => !SYSTEM_ATTRIBUTES.has(name))
    .map(([, attribute]) => attribute);

export interface SchemaSnapshot {
  numberOfContentTypesWithDraftAndPublish: number;
  numberOfContentTypesWithoutDraftAndPublish: number;
  numberOfLocalizedContentTypes: number;
  numberOfLocalizedFields: number;
  /** Field count per attribute type, such as `richtext` (Markdown) or `blocks`. */
  numberOfFieldsByType: Record<string, number>;
}

/**
 * Counts what the live schema uses, for the didStartServer event. It sends
 * counts only, never a content type, component or field name.
 *
 * It counts the content types of the project and of its plugins. It leaves out
 * the admin's own content types (`admin::`), which are the same in every project.
 */
export const getSchemaSnapshot = (
  contentTypes: Record<UID.ContentType, Schema.ContentType>,
  components: Record<UID.Component, Schema.Component>
): SchemaSnapshot => {
  const snapshot: SchemaSnapshot = {
    numberOfContentTypesWithDraftAndPublish: 0,
    numberOfContentTypesWithoutDraftAndPublish: 0,
    numberOfLocalizedContentTypes: 0,
    numberOfLocalizedFields: 0,
    numberOfFieldsByType: {},
  };

  const countFieldTypes = (model: Schema.ContentType | Schema.Component) => {
    for (const attribute of getUserAttributes(model)) {
      snapshot.numberOfFieldsByType[attribute.type] =
        (snapshot.numberOfFieldsByType[attribute.type] ?? 0) + 1;
    }
  };

  const projectContentTypes = Object.entries(contentTypes ?? {})
    .filter(([uid]) => !uid.startsWith('admin::'))
    .map(([, contentType]) => contentType);

  for (const contentType of projectContentTypes) {
    if (hasDraftAndPublish(contentType)) {
      snapshot.numberOfContentTypesWithDraftAndPublish += 1;
    } else {
      snapshot.numberOfContentTypesWithoutDraftAndPublish += 1;
    }

    // A field option takes effect only on a localized content type
    if (isLocalized(contentType)) {
      snapshot.numberOfLocalizedContentTypes += 1;
      snapshot.numberOfLocalizedFields +=
        getUserAttributes(contentType).filter(isLocalizedAttribute).length;
    }

    countFieldTypes(contentType);
  }

  Object.values(components ?? {}).forEach(countFieldTypes);

  return snapshot;
};
