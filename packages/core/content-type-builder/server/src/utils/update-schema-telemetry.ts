import type { Schema as StrapiSchema, UID } from '@strapi/types';

import type { Schema } from '../controllers/validation/schema';

export interface UpdateSchemaEventProperties {
  newContentTypes: number;
  editedContentTypes: number;
  deletedContentTypes: number;
  newComponents: number;
  editedComponents: number;
  deletedComponents: number;
  newContentTypesWithDraftAndPublish: number;
  newContentTypesWithoutDraftAndPublish: number;
  editedContentTypesWithDraftAndPublish: number;
  editedContentTypesWithoutDraftAndPublish: number;
  /** Edited content types whose Draft & Publish setting went from off to on. */
  enabledDraftAndPublish: number;
  /** Edited content types whose Draft & Publish setting went from on to off. */
  disabledDraftAndPublish: number;
}

/**
 * Counts what one update-schema request changes, for the didUpdateCTBSchemaBatch
 * event. It sends counts only, never a content type, component or field name.
 *
 * Call it before the write: it reads the current content types to tell when an
 * edit turns Draft & Publish on or off.
 */
export const getUpdateSchemaEventProperties = (
  data: Schema,
  currentContentTypes: Record<UID.ContentType, StrapiSchema.ContentType>
): UpdateSchemaEventProperties => {
  const properties: UpdateSchemaEventProperties = {
    newContentTypes: 0,
    editedContentTypes: 0,
    deletedContentTypes: 0,
    newComponents: 0,
    editedComponents: 0,
    deletedComponents: 0,
    newContentTypesWithDraftAndPublish: 0,
    newContentTypesWithoutDraftAndPublish: 0,
    editedContentTypesWithDraftAndPublish: 0,
    editedContentTypesWithoutDraftAndPublish: 0,
    enabledDraftAndPublish: 0,
    disabledDraftAndPublish: 0,
  };

  for (const contentType of data.contentTypes ?? []) {
    if (contentType.action === 'delete') {
      properties.deletedContentTypes += 1;
    } else if (contentType.action === 'create') {
      properties.newContentTypes += 1;

      if (contentType.draftAndPublish) {
        properties.newContentTypesWithDraftAndPublish += 1;
      } else {
        properties.newContentTypesWithoutDraftAndPublish += 1;
      }
    } else {
      properties.editedContentTypes += 1;

      if (contentType.draftAndPublish) {
        properties.editedContentTypesWithDraftAndPublish += 1;
      } else {
        properties.editedContentTypesWithoutDraftAndPublish += 1;
      }

      const current = currentContentTypes[contentType.uid];

      if (current !== undefined) {
        const hadDraftAndPublish = current.options?.draftAndPublish === true;

        if (!hadDraftAndPublish && contentType.draftAndPublish) {
          properties.enabledDraftAndPublish += 1;
        } else if (hadDraftAndPublish && !contentType.draftAndPublish) {
          properties.disabledDraftAndPublish += 1;
        }
      }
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
