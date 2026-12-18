import fs from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldComponent, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;
let baseRq: Rq;

const uploadImg = () => {
  const formData = new FormData();
  formData.append(
    'files',
    new Blob([fs.readFileSync(path.join(__dirname, 'rec.jpg'))], { type: 'image/jpeg' }),
    'rec.jpg'
  );

  return baseRq({
    method: 'POST',
    url: '/upload',
    formData,
  });
};

const components = {
  singleMedia: {
    uid: 'default.one-media',
    displayName: 'one-media',
    attributes: {
      media: {
        type: 'media',
      },
    },
  },
  multipleMedia: {
    uid: 'default.many-media',
    displayName: 'many-media',
    attributes: {
      media: {
        type: 'media',
        multiple: true,
      },
    },
  },
  withNested: {
    uid: 'default.with-nested',
    displayName: 'with-nested',
    attributes: {
      singleMedia: {
        type: 'component',
        component: 'default.one-media',
      },
      multipleMedia: {
        type: 'component',
        component: 'default.many-media',
      },
    },
  },
};

const ct = {
  displayName: 'withdynamiczonemedia',
  singularName: 'withdynamiczonemedia',
  pluralName: 'withdynamiczonemedias',
  attributes: {
    field: {
      type: 'dynamiczone',
      components: ['default.one-media', 'default.many-media', 'default.with-nested'],
    },
  },
};

describe('Not required dynamiczone', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'dynamiczones-with-media',
      scaffold(app) {
        scaffoldComponent(app, components.singleMedia);
        scaffoldComponent(app, components.multipleMedia);
        scaffoldComponent(app, components.withNested);
        scaffoldContentType(app, ct);
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });

    const token = ctx.seeded.apiTokens[0].accessKey;

    baseRq = asRq(createContentAPIClient(ctx.server, { token }));

    rq = asRq(createContentAPIClient(ctx.server, { token }));
    rq.setURLPrefix('/withdynamiczonemedias');
  });

  afterAll(stopAllServers);

  describe('Contains components with medias', () => {
    test('The medias are correctly related to the components on creation', async () => {
      const imgRes = await uploadImg();

      expect(imgRes.statusCode).toBe(201);
      const mediaId = imgRes.body[0].id;

      const res = await rq({
        method: 'POST',
        url: '/',
        body: {
          data: {
            field: [
              {
                __component: 'default.one-media',
                media: mediaId,
              },
              {
                __component: 'default.many-media',
                media: [mediaId, mediaId],
              },
            ],
          },
        },
        qs: {
          populate: ['field.media'],
        },
      });

      expect(res.statusCode).toBe(201);
      expect(Array.isArray(res.body.data.field)).toBe(true);
      expect(res.body.data).toMatchObject({
        field: [
          {
            id: expect.anything(),
            __component: 'default.one-media',
            media: {
              id: mediaId,
              url: expect.any(String),
            },
          },
          {
            id: expect.anything(),
            __component: 'default.many-media',
            media: [
              {
                id: mediaId,
                url: expect.any(String),
              },
            ],
          },
        ],
      });
    });

    test('The medias are correctly related to the components on edition', async () => {
      const imgRes = await uploadImg();

      expect(imgRes.statusCode).toBe(201);
      const mediaId = imgRes.body[0].id;

      const res = await rq({
        method: 'POST',
        url: '/',
        body: {
          data: {
            field: [
              {
                __component: 'default.one-media',
                media: mediaId,
              },
              {
                __component: 'default.many-media',
                media: [mediaId, mediaId],
              },
            ],
          },
        },
        qs: {
          populate: ['field'],
        },
      });

      expect(res.statusCode).toBe(201);
      expect(Array.isArray(res.body.data.field)).toBe(true);

      const newImgRes = await uploadImg();

      expect(newImgRes.statusCode).toBe(201);
      const newMediaId = newImgRes.body[0].id;
      const updateRes = await rq({
        method: 'PUT',
        url: `/${res.body.data.documentId}`,
        body: {
          data: {
            field: [
              {
                __component: 'default.one-media',
                media: newMediaId,
              },
              {
                __component: 'default.many-media',
                media: [newMediaId, newMediaId],
              },
            ],
          },
        },
        qs: {
          populate: ['field.media'],
        },
      });

      expect(updateRes.body.data).toMatchObject({
        field: [
          {
            id: expect.anything(),
            __component: 'default.one-media',
            media: {
              id: newMediaId,
              url: expect.any(String),
            },
          },
          {
            id: expect.anything(),
            __component: 'default.many-media',
            media: [
              {
                id: newMediaId,
                url: expect.any(String),
              },
            ],
          },
        ],
      });
    });

    test('The media are populated on the components', async () => {
      const imgRes = await uploadImg();

      expect(imgRes.statusCode).toBe(201);
      const mediaId = imgRes.body[0].id;

      const res = await rq({
        method: 'POST',
        url: '/',
        body: {
          data: {
            field: [
              {
                __component: 'default.one-media',
                media: mediaId,
              },
              {
                __component: 'default.many-media',
                media: [mediaId, mediaId],
              },
            ],
          },
        },
        qs: {
          populate: ['field'],
        },
      });

      expect(res.statusCode).toBe(201);

      const getRes = await rq({
        method: 'GET',
        url: `/${res.body.data.documentId}`,
        qs: {
          populate: ['field.media'],
        },
      });

      expect(getRes.body.data).toMatchObject({
        field: [
          {
            id: expect.anything(),
            __component: 'default.one-media',
            media: {
              id: mediaId,
              url: expect.any(String),
            },
          },
          {
            id: expect.anything(),
            __component: 'default.many-media',
            media: [
              {
                id: mediaId,
                url: expect.any(String),
              },
            ],
          },
        ],
      });
    });
  });

  describe('Contains components with nested components having medias', () => {
    test('The medias are correctly related to the nested components on creation', async () => {
      const imgRes = await uploadImg();

      expect(imgRes.statusCode).toBe(201);
      const mediaId = imgRes.body[0].id;

      const res = await rq({
        method: 'POST',
        url: '/',
        body: {
          data: {
            field: [
              {
                __component: 'default.with-nested',
                singleMedia: {
                  media: mediaId,
                },
                multipleMedia: {
                  media: [mediaId, mediaId],
                },
              },
            ],
          },
        },
        qs: {
          populate: ['field.singleMedia.media', 'field.multipleMedia.media'],
        },
      });

      expect(res.statusCode).toBe(201);
      expect(Array.isArray(res.body.data.field)).toBe(true);
      expect(res.body.data).toMatchObject({
        field: [
          {
            id: expect.anything(),
            __component: 'default.with-nested',
            singleMedia: {
              media: {
                id: mediaId,
                url: expect.any(String),
              },
            },
            multipleMedia: {
              media: [
                {
                  id: mediaId,
                  url: expect.any(String),
                },
              ],
            },
          },
        ],
      });
    });
  });
});
