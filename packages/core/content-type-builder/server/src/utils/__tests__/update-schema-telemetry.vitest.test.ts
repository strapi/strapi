import { describe, expect, it } from 'vitest';
import type { Schema as StrapiSchema, UID } from '@strapi/types';

import type { Schema } from '../../controllers/validation/schema';
import { getUpdateSchemaEventProperties } from '../update-schema-telemetry';

const currentContentTypes = {
  'api::post.post': { options: { draftAndPublish: true } },
  'api::page.page': { options: { draftAndPublish: false } },
  'api::tag.tag': { options: {} },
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

    expect(getUpdateSchemaEventProperties(data, currentContentTypes)).toMatchObject({
      newContentTypes: 1,
      editedContentTypes: 1,
      deletedContentTypes: 1,
      newComponents: 2,
      editedComponents: 1,
      deletedComponents: 1,
    });
  });

  it('counts the Draft & Publish setting of created and edited content types', () => {
    const data = payload({
      contentTypes: [
        { action: 'create', uid: 'api::a.a', draftAndPublish: true },
        { action: 'create', uid: 'api::b.b', draftAndPublish: false },
        { action: 'create', uid: 'api::c.c', draftAndPublish: false },
        { action: 'update', uid: 'api::tag.tag', draftAndPublish: true },
      ],
    } as unknown as Partial<Schema>);

    expect(getUpdateSchemaEventProperties(data, currentContentTypes)).toMatchObject({
      newContentTypesWithDraftAndPublish: 1,
      newContentTypesWithoutDraftAndPublish: 2,
      editedContentTypesWithDraftAndPublish: 1,
      editedContentTypesWithoutDraftAndPublish: 0,
    });
  });

  it('counts edits that turn Draft & Publish on or off', () => {
    const data = payload({
      contentTypes: [
        { action: 'update', uid: 'api::post.post', draftAndPublish: false },
        { action: 'update', uid: 'api::page.page', draftAndPublish: true },
        { action: 'update', uid: 'api::tag.tag', draftAndPublish: false },
      ],
    } as unknown as Partial<Schema>);

    expect(getUpdateSchemaEventProperties(data, currentContentTypes)).toMatchObject({
      enabledDraftAndPublish: 1,
      disabledDraftAndPublish: 1,
    });
  });
});
