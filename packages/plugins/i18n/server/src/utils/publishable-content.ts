import { isEqual, isEqualWith, omit } from 'lodash';

import { contentTypes as contentTypesUtils } from '@strapi/utils';
import type { Data, Schema } from '@strapi/types';
import { removeIds } from '../services/content-types';

interface LocaleRow {
  id: Data.ID;
  locale: string;
  updatedAt: string;
  publishedAt: string | null;
}

const getPublishableContentQuery = (schema: Schema.ContentType | Schema.Component) => {
  const select = ['id'];
  const populate: Record<string, unknown> = {};

  for (const name of contentTypesUtils.getVisibleAttributes(schema)) {
    const attribute = schema.attributes[name];

    switch (attribute.type) {
      case 'password':
        // Each publish hashes it again, so it always differs
        break;
      case 'media':
      case 'relation':
        // Selecting every field would also load `morphMany` links, which publish leaves on the draft
        populate[name] = { select: ['documentId', 'locale'] };
        break;
      case 'component':
        populate[name] = getPublishableContentQuery(strapi.getModel(attribute.component));
        break;
      case 'dynamiczone':
        populate[name] = {
          on: Object.fromEntries(
            attribute.components.map((uid) => [
              uid,
              getPublishableContentQuery(strapi.getModel(uid)),
            ])
          ),
        };
        break;
      default:
        select.push(name);
    }
  }

  return { select, populate };
};

const toPublishedContent = async (model: Schema.ContentType, row: LocaleRow) => {
  const content = await strapi.documents.utils.transformData(
    omit(row, ['locale', 'updatedAt', 'publishedAt']),
    { uid: model.uid, status: 'published', locale: row.locale, allowMissingId: true }
  );

  return removeIds(model)(content);
};

/** An empty relation reads `null`, and `{ set: [] }` when its target is not published. */
const isWithoutTarget = (value: unknown) => value === null || isEqual(value, { set: [] });

/** Whether publishing the draft would change the content of the published row. */
const hasUnpublishedEdits = async (
  model: Schema.ContentType,
  draft: LocaleRow,
  published: LocaleRow
) => {
  const draftContent = await toPublishedContent(model, draft);
  const publishedContent = await toPublishedContent(model, published);

  return !isEqualWith(draftContent, publishedContent, (a, b) =>
    isWithoutTarget(a) && isWithoutTarget(b) ? true : undefined
  );
};

export { getPublishableContentQuery, hasUnpublishedEdits };
export type { LocaleRow };
