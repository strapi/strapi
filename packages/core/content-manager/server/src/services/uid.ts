import _ from 'lodash';
import slugify from '@sindresorhus/slugify';

import { contentTypes } from '@strapi/utils';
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
    const filters = { [field]: { $startsWith: value } };

    let foundDocuments = await strapi
      .documents(contentTypeUID)
      .findMany({ filters, locale, status: 'draft' });

    if (contentTypes.hasDraftAndPublish(strapi.getModel(contentTypeUID))) {
      // A document can always publish over its own published version
      const publishedDocuments = await strapi.documents(contentTypeUID).findMany({
        filters: documentId ? { ...filters, documentId: { $ne: documentId } } : filters,
        locale,
        status: 'published',
      });

      foundDocuments = [...foundDocuments, ...publishedDocuments];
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
    const filters = { [field]: value };

    const draftCount = await strapi
      .documents(contentTypeUID)
      .count({ filters, locale, status: 'draft' });

    if (draftCount > 0) {
      return false;
    }

    if (!contentTypes.hasDraftAndPublish(strapi.getModel(contentTypeUID))) {
      return true;
    }

    // A document can always publish over its own published version
    const publishedCount = await strapi.documents(contentTypeUID).count({
      filters: documentId ? { ...filters, documentId: { $ne: documentId } } : filters,
      locale,
      status: 'published',
    });

    return publishedCount === 0;
  },
});
