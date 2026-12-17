import type { Schema as StrapiSchema, Struct, UID } from '@strapi/types';

import type { Schema } from '../controllers/validation/schema';

export interface UpdateSchemaEventProperties {
  newContentTypes: number;
  editedContentTypes: number;
  deletedContentTypes: number;
  newComponents: number;
  editedComponents: number;
  deletedComponents: number;
}

/** A content type setting that the didChangeContentTypeSetting event reports. */
export type ContentTypeSetting = 'draftAndPublish' | 'i18n';

export type UpdateSchemaEvent =
  | {
      name: 'didCreateContentType';
      eventProperties: {
        kind: Struct.ContentTypeKind;
        hasDraftAndPublish: boolean;
        localized: boolean;
      };
    }
  | {
      name: 'didChangeContentTypeSetting';
      eventProperties: {
        kind: Struct.ContentTypeKind;
        setting: ContentTypeSetting;
        oldValue: boolean;
        newValue: boolean;
      };
    };

const isLocalized = (pluginOptions: unknown) => {
  const i18n = (pluginOptions as { i18n?: { localized?: unknown } } | undefined)?.i18n;

  return i18n?.localized === true;
};

/**
 * Counts what one update-schema request changes, for the didUpdateCTBSchemaBatch
 * event. It sends counts only, never a content type, component or field name.
 */
export const getUpdateSchemaEventProperties = (data: Schema): UpdateSchemaEventProperties => {
  const properties: UpdateSchemaEventProperties = {
    newContentTypes: 0,
    editedContentTypes: 0,
    deletedContentTypes: 0,
    newComponents: 0,
    editedComponents: 0,
    deletedComponents: 0,
  };

  for (const contentType of data.contentTypes ?? []) {
    if (contentType.action === 'delete') {
      properties.deletedContentTypes += 1;
    } else if (contentType.action === 'create') {
      properties.newContentTypes += 1;
    } else {
      properties.editedContentTypes += 1;
    }
  }

  for (const component of data.components ?? []) {
    if (component.action === 'delete') {
      properties.deletedComponents += 1;
    } else if (component.action === 'create') {
      properties.newComponents += 1;
    } else {
      properties.editedComponents += 1;
    }
  }

  return properties;
};

/**
 * Lists the events of one update-schema request, one per content type change:
 * - didCreateContentType for each content type it creates, with the Draft &
 *   Publish and i18n settings. It keeps the name of the v4 event.
 * - didChangeContentTypeSetting for each existing content type whose Draft &
 *   Publish or i18n setting it switches on or off, with the old and new value.
 *
 * Call it before the write: it reads the current content types to find the old
 * values. The save replaces `pluginOptions` with the payload's value, so the
 * payload holds the new i18n setting.
 */
export const getUpdateSchemaEvents = (
  data: Schema,
  currentContentTypes: Record<UID.ContentType, StrapiSchema.ContentType>
): UpdateSchemaEvent[] => {
  const events: UpdateSchemaEvent[] = [];

  for (const contentType of data.contentTypes ?? []) {
    if (contentType.action === 'create') {
      events.push({
        name: 'didCreateContentType',
        eventProperties: {
          kind: contentType.kind,
          hasDraftAndPublish: contentType.draftAndPublish === true,
          localized: isLocalized(contentType.pluginOptions),
        },
      });
    }

    const current =
      contentType.action === 'update' && Object.hasOwn(currentContentTypes, contentType.uid)
        ? currentContentTypes[contentType.uid]
        : undefined;

    if (contentType.action !== 'update' || current === undefined) {
      continue;
    }

    const kind = contentType.kind ?? current.kind;
    const settings: Array<[ContentTypeSetting, boolean, boolean]> = [
      [
        'draftAndPublish',
        current.options?.draftAndPublish === true,
        contentType.draftAndPublish === true,
      ],
      ['i18n', isLocalized(current.pluginOptions), isLocalized(contentType.pluginOptions)],
    ];

    for (const [setting, oldValue, newValue] of settings) {
      if (oldValue !== newValue) {
        events.push({
          name: 'didChangeContentTypeSetting',
          eventProperties: { kind, setting, oldValue, newValue },
        });
      }
    }
  }

  return events;
};
