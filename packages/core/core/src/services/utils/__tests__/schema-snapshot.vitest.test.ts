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

/** Matches `isLocalizedContentType` of the i18n plugin. */
const i18nEnabled = (model: Schema.ContentType) =>
  (model.pluginOptions?.i18n as { localized?: boolean } | undefined)?.localized === true;

/** What `strapi.localization` returns when no localization plugin is enabled. */
const i18nDisabled = () => false;

const emptySnapshot = {
  numberOfContentTypesWithDraftAndPublish: 0,
  numberOfContentTypesWithoutDraftAndPublish: 0,
  numberOfLocalizedFields: 0,
  numberOfRichtextFields: 0,
  numberOfBlocksFields: 0,
  numberOfRichTextCustomFieldsByPlugin: {},
};

describe('getSchemaSnapshot', () => {
  it('counts content types with Draft & Publish on and off', () => {
    const contentTypes: Record<UID.ContentType, Schema.ContentType> = {
      'api::article.article': contentType({ options: { draftAndPublish: true } }),
      'api::page.page': contentType({ options: { draftAndPublish: false } }),
      'api::tag.tag': contentType({}),
    };

    expect(getSchemaSnapshot(contentTypes, {}, i18nEnabled)).toMatchObject({
      numberOfContentTypesWithDraftAndPublish: 1,
      numberOfContentTypesWithoutDraftAndPublish: 2,
    });
  });

  it('leaves out the admin and plugin content types and the components only they use', () => {
    const contentTypes: Record<UID.ContentType, Schema.ContentType> = {
      'admin::user': contentType({ attributes: { bio: { type: 'richtext' } } }),
      'plugin::blog.post': contentType({
        ...localized,
        options: { draftAndPublish: true },
        attributes: {
          body: { type: 'blocks', ...localized },
          seo: { type: 'component', component: 'shared.seo' },
        },
      }),
    };
    const components: Record<UID.Component, Schema.Component> = {
      'shared.seo': component({ description: { type: 'richtext' } }),
    };

    expect(getSchemaSnapshot(contentTypes, components, i18nEnabled)).toEqual(emptySnapshot);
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
          // i18n and Review Workflows add hidden attributes, which the user did not create
          locale: { type: 'string', visible: false },
          localizations: { type: 'relation', visible: false },
          strapi_stage: { type: 'relation', visible: false },
          strapi_assignee: { type: 'relation', visible: false },
          createdBy: { type: 'relation', visible: false },
        },
      }),
      // A field option has no effect when its content type is not localized
      'api::page.page': contentType({
        attributes: { title: { type: 'string', ...localized } },
      }),
    };

    expect(getSchemaSnapshot(contentTypes, {}, i18nEnabled).numberOfLocalizedFields).toBe(3);
  });

  it('counts no localized fields when no localization plugin is enabled', () => {
    const contentTypes: Record<UID.ContentType, Schema.ContentType> = {
      'api::article.article': contentType({
        ...localized,
        attributes: { title: { type: 'string', ...localized }, slug: { type: 'uid' } },
      }),
    };

    expect(getSchemaSnapshot(contentTypes, {}, i18nDisabled).numberOfLocalizedFields).toBe(0);
  });

  it('counts a custom field plugin named like an Object.prototype key', () => {
    const contentTypes: Record<UID.ContentType, Schema.ContentType> = {
      'api::article.article': contentType({
        attributes: {
          body: { type: 'richtext', customField: 'plugin::constructor.editor' },
          intro: { type: 'richtext', customField: 'plugin::constructor.editor' },
        },
      }),
    };

    expect(
      getSchemaSnapshot(contentTypes, {}, i18nEnabled).numberOfRichTextCustomFieldsByPlugin
    ).toEqual({ constructor: 2 });
  });

  it('counts rich text fields per editor, in content types, components and dynamic zones', () => {
    const contentTypes: Record<UID.ContentType, Schema.ContentType> = {
      'api::article.article': contentType({
        attributes: {
          body: { type: 'richtext' },
          content: { type: 'blocks' },
          intro: { type: 'richtext', customField: 'plugin::ckeditor5.CKEditor' },
          notes: { type: 'richtext', customField: 'global::my-editor' },
          // A custom field that is not rich text is left out
          colour: { type: 'string', customField: 'plugin::color-picker.color' },
          title: { type: 'string' },
          quote: { type: 'component', component: 'shared.quote' },
          sections: { type: 'dynamiczone', components: ['shared.quote', 'shared.section'] },
        },
      }),
      'api::page.page': contentType({
        attributes: { quote: { type: 'component', component: 'shared.quote' } },
      }),
    };
    const components: Record<UID.Component, Schema.Component> = {
      // Used three times, counted once
      'shared.quote': component({ text: { type: 'richtext' } }),
      'shared.section': component({
        body: { type: 'richtext', customField: 'plugin::ckeditor5.CKEditor' },
        nested: { type: 'component', component: 'shared.nested' },
      }),
      'shared.nested': component({ content: { type: 'blocks' } }),
      'shared.unused': component({ text: { type: 'richtext' } }),
    };

    expect(getSchemaSnapshot(contentTypes, components, i18nEnabled)).toMatchObject({
      numberOfRichtextFields: 2,
      numberOfBlocksFields: 2,
      numberOfRichTextCustomFieldsByPlugin: { ckeditor5: 2, global: 1 },
    });
  });
});
