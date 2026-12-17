import { describe, expect, it } from 'vitest';
import type { Schema, UID } from '@strapi/types';

import { getSchemaSnapshot } from '../schema-snapshot';

const contentType = (overrides: Record<string, unknown>) =>
  ({
    modelType: 'contentType',
    kind: 'collectionType',
    attributes: {},
    ...overrides,
  }) as unknown as Schema.ContentType;

const component = (attributes: Record<string, unknown>) =>
  ({ modelType: 'component', attributes }) as unknown as Schema.Component;

const localized = { pluginOptions: { i18n: { localized: true } } };

describe('getSchemaSnapshot', () => {
  it('counts content types with Draft & Publish on and off', () => {
    const contentTypes: Record<UID.ContentType, Schema.ContentType> = {
      'api::article.article': contentType({ options: { draftAndPublish: true } }),
      'plugin::blog.post': contentType({ options: { draftAndPublish: false } }),
      'api::page.page': contentType({}),
    };

    expect(getSchemaSnapshot(contentTypes, {})).toMatchObject({
      numberOfContentTypesWithDraftAndPublish: 1,
      numberOfContentTypesWithoutDraftAndPublish: 2,
    });
  });

  it('leaves out the admin content types', () => {
    const contentTypes: Record<UID.ContentType, Schema.ContentType> = {
      'admin::user': contentType({ attributes: { firstname: { type: 'string' } } }),
    };

    expect(getSchemaSnapshot(contentTypes, {})).toEqual({
      numberOfContentTypesWithDraftAndPublish: 0,
      numberOfContentTypesWithoutDraftAndPublish: 0,
      numberOfLocalizedContentTypes: 0,
      numberOfLocalizedFields: 0,
      numberOfFieldsByType: {},
    });
  });

  it('counts localized fields the way i18n does, on localized content types only', () => {
    const contentTypes: Record<UID.ContentType, Schema.ContentType> = {
      'api::article.article': contentType({
        ...localized,
        attributes: {
          title: { type: 'string', ...localized },
          summary: { type: 'text' },
          // i18n always localizes relation and UID fields
          slug: { type: 'uid' },
          author: { type: 'relation' },
          locale: { type: 'string' },
          localizations: { type: 'relation' },
        },
      }),
      // A field option has no effect when its content type is not localized
      'api::page.page': contentType({
        attributes: { title: { type: 'string', ...localized } },
      }),
    };

    expect(getSchemaSnapshot(contentTypes, {})).toMatchObject({
      numberOfLocalizedContentTypes: 1,
      numberOfLocalizedFields: 3,
    });
  });

  it('counts fields per type in content types and components, without system fields', () => {
    const contentTypes: Record<UID.ContentType, Schema.ContentType> = {
      'api::article.article': contentType({
        attributes: {
          body: { type: 'richtext' },
          content: { type: 'blocks' },
          createdAt: { type: 'datetime' },
          updatedAt: { type: 'datetime' },
          publishedAt: { type: 'datetime' },
          createdBy: { type: 'relation' },
          updatedBy: { type: 'relation' },
          localizations: { type: 'relation' },
        },
      }),
    };
    const components: Record<UID.Component, Schema.Component> = {
      'shared.quote': component({ text: { type: 'richtext' } }),
    };

    expect(getSchemaSnapshot(contentTypes, components).numberOfFieldsByType).toEqual({
      richtext: 2,
      blocks: 1,
    });
  });
});
