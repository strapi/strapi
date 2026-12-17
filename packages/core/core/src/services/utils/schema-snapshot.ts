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

/** Field types that hold rich text. A custom field built on one of them is a rich text editor. */
const RICH_TEXT_TYPES = new Set<string>(['richtext', 'blocks']);

type Model = Schema.ContentType | Schema.Component;

/** An attribute as it is after loading: a custom field keeps its uid in `customField`. */
type LoadedAttribute = Schema.Attribute.AnyAttribute & { customField?: string };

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

const getUserAttributes = (model: Model): LoadedAttribute[] =>
  Object.entries(model.attributes ?? {})
    .filter(([name]) => !SYSTEM_ATTRIBUTES.has(name))
    .map(([, attribute]) => attribute as LoadedAttribute);

/**
 * Returns the plugin that registers a custom field, such as `ckeditor5` for
 * `plugin::ckeditor5.CKEditor`. A custom field of the application itself
 * (`global::…`) returns `global`, because the user chose its name.
 */
const getCustomFieldPlugin = (customField: string) => {
  const [namespace, rest = ''] = customField.split('::');

  if (namespace === 'plugin') {
    return rest.split('.')[0] || 'unknown';
  }

  return 'global';
};

/** Returns the uids of the components that an attribute holds. */
const getNestedComponents = (attribute: LoadedAttribute): UID.Component[] => {
  if (attribute.type === 'component') {
    return [attribute.component];
  }

  if (attribute.type === 'dynamiczone') {
    return attribute.components ?? [];
  }

  return [];
};

export interface SchemaSnapshot {
  numberOfContentTypesWithDraftAndPublish: number;
  numberOfContentTypesWithoutDraftAndPublish: number;
  /**
   * Localized fields on localized content types. The i18n plugin already sends
   * the number of localized content types and locales in didInitializeI18n.
   */
  numberOfLocalizedFields: number;
  /** Fields of the built-in Markdown editor (`richtext`). */
  numberOfRichtextFields: number;
  /** Fields of the built-in Blocks editor. */
  numberOfBlocksFields: number;
  /** Rich text custom fields per plugin that registers them, such as `{ ckeditor5: 3 }`. */
  numberOfRichTextCustomFieldsByPlugin: Record<string, number>;
}

/**
 * Counts what the live schema uses, for the didStartServer event. It sends
 * counts only, never a content type, component or field name.
 *
 * It counts only the project's own content types (`api::`) and the components
 * they use, also inside other components and dynamic zones. It leaves out the
 * admin and plugin content types, because the project did not create them.
 */
export const getSchemaSnapshot = (
  contentTypes: Record<UID.ContentType, Schema.ContentType>,
  components: Record<UID.Component, Schema.Component>
): SchemaSnapshot => {
  const snapshot: SchemaSnapshot = {
    numberOfContentTypesWithDraftAndPublish: 0,
    numberOfContentTypesWithoutDraftAndPublish: 0,
    numberOfLocalizedFields: 0,
    numberOfRichtextFields: 0,
    numberOfBlocksFields: 0,
    numberOfRichTextCustomFieldsByPlugin: {},
  };

  const countRichTextFields = (model: Model) => {
    for (const attribute of getUserAttributes(model)) {
      if (!RICH_TEXT_TYPES.has(attribute.type)) {
        continue;
      }

      if (attribute.customField) {
        const plugin = getCustomFieldPlugin(attribute.customField);
        snapshot.numberOfRichTextCustomFieldsByPlugin[plugin] =
          (snapshot.numberOfRichTextCustomFieldsByPlugin[plugin] ?? 0) + 1;
      } else if (attribute.type === 'richtext') {
        snapshot.numberOfRichtextFields += 1;
      } else {
        snapshot.numberOfBlocksFields += 1;
      }
    }
  };

  const projectContentTypes = Object.entries(contentTypes ?? {})
    .filter(([uid]) => uid.startsWith('api::'))
    .map(([, contentType]) => contentType);

  // Each component is counted once, however many models use it
  const usedComponents = new Set<UID.Component>();
  const componentsToVisit: UID.Component[] = [];

  const collectComponents = (model: Model) => {
    for (const attribute of getUserAttributes(model)) {
      for (const uid of getNestedComponents(attribute)) {
        if (!usedComponents.has(uid)) {
          usedComponents.add(uid);
          componentsToVisit.push(uid);
        }
      }
    }
  };

  for (const contentType of projectContentTypes) {
    if (hasDraftAndPublish(contentType)) {
      snapshot.numberOfContentTypesWithDraftAndPublish += 1;
    } else {
      snapshot.numberOfContentTypesWithoutDraftAndPublish += 1;
    }

    // A field option takes effect only on a localized content type
    if (isLocalized(contentType)) {
      snapshot.numberOfLocalizedFields +=
        getUserAttributes(contentType).filter(isLocalizedAttribute).length;
    }

    countRichTextFields(contentType);
    collectComponents(contentType);
  }

  let uid = componentsToVisit.pop();

  while (uid !== undefined) {
    const component = components?.[uid];

    if (component) {
      countRichTextFields(component);
      collectComponents(component);
    }

    uid = componentsToVisit.pop();
  }

  return snapshot;
};
