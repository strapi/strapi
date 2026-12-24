import _ from 'lodash';
import slugify from '@sindresorhus/slugify';

import type { Core, Data, Schema, UID } from '@strapi/types';

export default ({ strapi }: { strapi: Core.Strapi }) => ({
  async generateUIDField({
    contentTypeUID,
    field,
    data,
    locale,
    documentId,
  }: {
    contentTypeUID: UID.ContentType;
    field: string;
    data: Record<string, any>;
    locale?: string;
    documentId?: Data.DocumentID;
  }) {
    const contentType = strapi.contentTypes[contentTypeUID];
    const { attributes } = contentType;

    const {
      targetField,
      default: defaultValue,
      options,
    } = attributes[field] as Schema.Attribute.UID;

    // @ts-expect-error targetField can be undefined
    const targetValue: unknown = _.get(data, targetField);

    // Only strings can be slugified. Any other value, or a string that slugifies to nothing
    // (whitespace, punctuation, emoji, zero-width characters), falls back like an empty one
    const targetSlug = typeof targetValue === 'string' ? slugify(targetValue, options) : '';

    if (targetSlug !== '') {
      return this.findUniqueUID({
        contentTypeUID,
        field,
        value: targetSlug,
        locale,
        documentId,
      });
    }

    return this.findUniqueUID({
      contentTypeUID,
      field,
      value: slugify(
        _.isFunction(defaultValue) ? defaultValue() : defaultValue || contentType.modelName,
        options
      ),
      locale,
      documentId,
    });
  },

  async findUniqueUID({
    contentTypeUID,
    field,
    value,
    locale,
    documentId,
  }: {
    contentTypeUID: UID.ContentType;
    field: string;
    value: string;
    locale?: string;
    documentId?: Data.DocumentID;
  }) {
    // Look at drafts and published versions: publishing is refused when a published entry
    // already uses the value, so a value only held by a published version is not free either
    const foundDocuments = (
      await Promise.all(
        (['draft', 'published'] as const).map((status) =>
          strapi.documents(contentTypeUID).findMany({
            filters: {
              [field]: { $startsWith: value },
              // The document being edited may keep the value its own published version uses
              ...(status === 'published' && documentId ? { documentId: { $ne: documentId } } : {}),
            },
            locale,
            status,
          })
        )
      )
    ).flat();

    if (foundDocuments.length === 0) {
      // If there are no documents found we can return the value as is
      return value;
    }

    const possibleCollisions: string[] = foundDocuments.map((doc: any) => doc[field]);

    // If there are no documents sharing the proposed UID, we can return the value as is
    if (!possibleCollisions.includes(value)) {
      return value;
    }

    let i = 1;
    let tmpUId = `${value}-${i}`;
    while (possibleCollisions.includes(tmpUId)) {
      // While there are documents sharing the proposed UID, we need to find a new one
      // by incrementing the suffix until we find a unique one
      i += 1;
      tmpUId = `${value}-${i}`;
    }

    return tmpUId;
  },

  async checkUIDAvailability({
    contentTypeUID,
    field,
    value,
    locale,
    documentId,
  }: {
    contentTypeUID: UID.ContentType;
    field: string;
    value: string;
    locale?: string;
    documentId?: Data.DocumentID;
  }) {
    const draftCount = await strapi.documents(contentTypeUID).count({
      filters: {
        [field]: value,
      },
      locale,
      status: 'draft',
    });

    if (draftCount && draftCount > 0) {
      // If there are documents sharing the proposed UID, we can return false
      return false;
    }

    // Publishing is refused when another published entry already uses the value,
    // even if its draft has moved on to a new one. The document being edited may keep its own value.
    const publishedCount = await strapi.documents(contentTypeUID).count({
      filters: {
        [field]: value,
        ...(documentId ? { documentId: { $ne: documentId } } : {}),
      },
      locale,
      status: 'published',
    });

    return !(publishedCount && publishedCount > 0);
  },
});
