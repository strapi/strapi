import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  setupApp,
  SUPER_ADMIN,
  type TestApp,
} from '../../../helpers';
import { asRq, fixture, type Rq, type RqResponse } from '../utils/upload-files';

const modelUID: UID.ContentType = 'api::model.model';
const componentUID: UID.Component = 'default.component';

let ctx: TestApp;
let baseRequest: Rq;
let rq: Rq;

const uploadImg = (fileName: string) => {
  return baseRequest({
    method: 'POST',
    url: '/upload',
    formData: {
      files: fixture(fileName),
    },
  });
};

let repeatable: Data.ID[];
let singleMedia: Data.ID;
let mediaEntry = {};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-private-file-signing',
    scaffold(app) {
      scaffoldComponent(app, {
        uid: componentUID,
        displayName: 'component',
        attributes: {
          media_repeatable: {
            type: 'media',
            multiple: true,
          },
          media: {
            type: 'media',
            multiple: false,
          },
        },
      });
      scaffoldContentType(app, {
        singularName: 'model',
        pluralName: 'models',
        displayName: 'Model',
        attributes: {
          name: {
            type: 'text',
          },
          media: {
            type: 'media',
          },
          media_repeatable: {
            type: 'media',
            multiple: true,
          },
          compo_media: {
            type: 'component',
            component: componentUID,
          },
          compo_media_repeatable: {
            type: 'component',
            repeatable: true,
            component: componentUID,
          },
          dynamicZone: {
            type: 'dynamiczone',
            components: [componentUID],
          },
        },
      });
      scaffoldServerScript(app, path.join(__dirname, 'server/private-file-signing.js'));
    },
  });

  const admin = await createAdminClient(ctx.server, SUPER_ADMIN);
  baseRequest = asRq(admin);

  rq = asRq(
    createClient(ctx.server, {
      token: admin.token,
      prefix: `/content-manager/collection-types/${modelUID}`,
    })
  );

  const imgRes = [await uploadImg('rec.jpg'), await uploadImg('strapi.jpg')];
  imgRes.forEach((img) => expect(img.statusCode).toBe(201));

  repeatable = imgRes.map((img) => img.body[0].id);
  singleMedia = imgRes[0].body[0].id;
  mediaEntry = {
    media: singleMedia,
    media_repeatable: repeatable,
  };
});

afterAll(stopAllServers);

describe('Upload Plugin url signing', () => {
  let documentId: Data.DocumentID;

  const responseExpectations = (result: RqResponse, statusCode: number) => {
    expect(result.statusCode).toBe(statusCode);

    const entry = result.body.data;

    expect(entry.media.url).toEqual('signedUrl');

    expect(entry.media_repeatable).toHaveLength(2);
    for (const media of entry.media_repeatable) {
      expect(media.url).toEqual('signedUrl');
    }

    expect(entry.compo_media.media.url).toEqual('signedUrl');
    expect(entry.compo_media.media_repeatable).toHaveLength(2);
    for (const media of entry.compo_media.media_repeatable) {
      expect(media.url).toEqual('signedUrl');
    }

    expect(entry.compo_media_repeatable).toHaveLength(2);
    for (const component of entry.compo_media_repeatable) {
      expect(component.media.url).toEqual('signedUrl');
      expect(component.media_repeatable).toHaveLength(2);
      for (const media of component.media_repeatable) {
        expect(media.url).toEqual('signedUrl');
      }
    }

    expect(entry.dynamicZone).toHaveLength(1);
    for (const component of entry.dynamicZone) {
      expect(component.media.url).toEqual('signedUrl');
      expect(component.media_repeatable).toHaveLength(2);
      for (const media of component.media_repeatable) {
        expect(media.url).toEqual('signedUrl');
      }
    }
  };

  test('returns signed media URLs on content creation', async () => {
    const creationResult = await rq({
      method: 'POST',
      url: '/',
      body: {
        name: 'name',
        media: singleMedia,
        media_repeatable: repeatable,
        compo_media: mediaEntry,
        compo_media_repeatable: [mediaEntry, mediaEntry],
        dynamicZone: [
          {
            __component: componentUID,
            ...mediaEntry,
          },
        ],
      },
      qs: {
        populate: ['name'],
      },
    });

    documentId = creationResult.body.data?.documentId;
    responseExpectations(creationResult, 201);
  });

  test('returns signed media URLs when we GET content', async () => {
    const result = await baseRequest({
      method: 'GET',
      url: `/content-manager/collection-types/${modelUID}/${documentId}`,
    });

    responseExpectations(result, 200);
  });
});
