import { describe, expect, it } from 'vitest';
import type { Schema as StrapiSchema, UID } from '@strapi/types';

import type { Schema } from '../../controllers/validation/schema';
import { getUpdateSchemaEventProperties, getUpdateSchemaEvents } from '../update-schema-telemetry';

const localized = { i18n: { localized: true } };

const currentContentTypes = {
  'api::post.post': {
    kind: 'collectionType',
    options: { draftAndPublish: true },
    pluginOptions: localized,
  },
  'api::page.page': { kind: 'singleType', options: { draftAndPublish: false }, pluginOptions: {} },
  'api::tag.tag': { kind: 'collectionType', options: {} },
} as unknown as Record<UID.ContentType, StrapiSchema.ContentType>;

const payload = (data: Partial<Schema>) =>
  ({ components: [], contentTypes: [], ...data }) as unknown as Schema;

describe('getUpdateSchemaEventProperties', () => {
  it('counts content types and components by action', () => {
    const data = payload({
      contentTypes: [
        { action: 'create', uid: 'api::a.a', draftAndPublish: true },
        { action: 'update', uid: 'api::tag.tag', draftAndPublish: false },
        { action: 'delete', uid: 'api::b.b' },
      ],
      components: [
        { action: 'create', uid: 'shared.a' },
        { action: 'create', uid: 'shared.b' },
        { action: 'update', uid: 'shared.c' },
        { action: 'delete', uid: 'shared.d' },
      ],
    } as unknown as Partial<Schema>);

    expect(getUpdateSchemaEventProperties(data)).toEqual({
      newContentTypes: 1,
      editedContentTypes: 1,
      deletedContentTypes: 1,
      newComponents: 2,
      editedComponents: 1,
      deletedComponents: 1,
    });
  });
});

describe('getUpdateSchemaEvents', () => {
  it('sends didCreateContentType with the kind, Draft & Publish and i18n settings', () => {
    const data = payload({
      contentTypes: [
        {
          action: 'create',
          uid: 'api::a.a',
          kind: 'collectionType',
          draftAndPublish: true,
          pluginOptions: localized,
        },
        {
          action: 'create',
          uid: 'api::b.b',
          kind: 'singleType',
          draftAndPublish: false,
          pluginOptions: {},
        },
      ],
    } as unknown as Partial<Schema>);

    expect(getUpdateSchemaEvents(data, currentContentTypes)).toEqual([
      {
        name: 'didCreateContentType',
        eventProperties: { kind: 'collectionType', hasDraftAndPublish: true, localized: true },
      },
      {
        name: 'didCreateContentType',
        eventProperties: { kind: 'singleType', hasDraftAndPublish: false, localized: false },
      },
    ]);
  });

  it('sends didChangeContentTypeSetting when an edit switches Draft & Publish or i18n', () => {
    const data = payload({
      contentTypes: [
        // Both settings switched off
        { action: 'update', uid: 'api::post.post', draftAndPublish: false, pluginOptions: {} },
        // Both settings switched on
        {
          action: 'update',
          uid: 'api::page.page',
          draftAndPublish: true,
          pluginOptions: localized,
        },
        // No setting changed
        { action: 'update', uid: 'api::tag.tag', draftAndPublish: false, pluginOptions: {} },
      ],
    } as unknown as Partial<Schema>);

    expect(getUpdateSchemaEvents(data, currentContentTypes)).toEqual([
      {
        name: 'didChangeContentTypeSetting',
        eventProperties: {
          kind: 'collectionType',
          setting: 'draftAndPublish',
          oldValue: true,
          newValue: false,
        },
      },
      {
        name: 'didChangeContentTypeSetting',
        eventProperties: {
          kind: 'collectionType',
          setting: 'i18n',
          oldValue: true,
          newValue: false,
        },
      },
      {
        name: 'didChangeContentTypeSetting',
        eventProperties: {
          kind: 'singleType',
          setting: 'draftAndPublish',
          oldValue: false,
          newValue: true,
        },
      },
      {
        name: 'didChangeContentTypeSetting',
        eventProperties: { kind: 'singleType', setting: 'i18n', oldValue: false, newValue: true },
      },
    ]);
  });

  it('uses the new kind when the same edit changes it', () => {
    const data = payload({
      contentTypes: [
        {
          action: 'update',
          uid: 'api::tag.tag',
          kind: 'singleType',
          draftAndPublish: true,
          pluginOptions: {},
        },
      ],
    } as unknown as Partial<Schema>);

    expect(getUpdateSchemaEvents(data, currentContentTypes)).toEqual([
      {
        name: 'didChangeContentTypeSetting',
        eventProperties: {
          kind: 'singleType',
          setting: 'draftAndPublish',
          oldValue: false,
          newValue: true,
        },
      },
    ]);
  });

  it('sends nothing for deletes, component changes or unknown content types', () => {
    const data = payload({
      contentTypes: [
        { action: 'delete', uid: 'api::post.post' },
        { action: 'update', uid: 'api::unknown.unknown', draftAndPublish: true },
      ],
      components: [{ action: 'create', uid: 'shared.a' }],
    } as unknown as Partial<Schema>);

    expect(getUpdateSchemaEvents(data, currentContentTypes)).toEqual([]);
  });
});
