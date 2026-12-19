import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, fixture, type Rq } from '../utils/upload-files';

let ctx: TestApp;
let rq: Rq;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-file-image',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'dog',
        pluralName: 'dogs',
        displayName: 'Dog',
        attributes: {
          profilePicture: {
            type: 'media',
          },
        },
      });
    },
  });
  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
});

afterAll(stopAllServers);

describe('Upload', () => {
  describe('POST /upload => Upload a file', () => {
    test('Simple image upload', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: fixture('rec.jpg'),
        },
      });

      expect(res.statusCode).toBe(201);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(1);
      expect(res.body[0]).toEqual(
        expect.objectContaining({
          id: expect.anything(),
          name: 'rec.jpg',
          ext: '.jpg',
          mime: 'image/jpeg',
          hash: expect.any(String),
          size: expect.any(Number),
          width: expect.any(Number),
          height: expect.any(Number),
          url: expect.any(String),
          provider: 'local',
        })
      );
    });

    test('Generates a thumbnail on large enough files', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: fixture('thumbnail_target.png'),
        },
      });

      expect(res.statusCode).toBe(201);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(1);
      expect(res.body[0]).toEqual(
        expect.objectContaining({
          id: expect.anything(),
          name: 'thumbnail_target.png',
          ext: '.png',
          mime: 'image/png',
          hash: expect.any(String),
          size: expect.any(Number),
          width: expect.any(Number),
          height: expect.any(Number),
          url: expect.any(String),
          provider: 'local',
          formats: {
            thumbnail: {
              name: 'thumbnail_thumbnail_target.png',
              hash: expect.any(String),
              ext: '.png',
              mime: 'image/png',
              size: expect.any(Number),
              sizeInBytes: expect.any(Number),
              width: expect.any(Number),
              height: expect.any(Number),
              url: expect.any(String),
              path: null,
            },
          },
        })
      );
    });
  });

  describe('POST /upload?id=<id> => Replace a file', () => {
    const uploadFile = async (fileName: string) => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: fixture(fileName),
        },
      });

      expect(res.statusCode).toBe(201);

      return res.body[0];
    };

    const replaceFile = async (id: Data.ID, fileName: string) => {
      const res = await rq({
        method: 'POST',
        url: `/upload?id=${id}`,
        formData: {
          files: fixture(fileName),
        },
      });

      expect(res.statusCode).toBe(200);

      return res.body;
    };

    const getFile = async (id: Data.ID) => {
      const res = await rq({ method: 'GET', url: `/upload/files/${id}` });

      expect(res.statusCode).toBe(200);

      return res.body;
    };

    test('Replacing an image with a non-image clears the image dimensions and formats', async () => {
      const image = await uploadFile('thumbnail_target.png');

      expect(image.width).toEqual(expect.any(Number));
      expect(image.height).toEqual(expect.any(Number));
      expect(image.formats).toEqual({ thumbnail: expect.any(Object) });

      const replaced = await replaceFile(image.id, 'rec.txt');

      expect(replaced).toMatchObject({
        mime: 'text/plain',
        width: null,
        height: null,
        formats: null,
      });
      expect(await getFile(image.id)).toMatchObject({
        mime: 'text/plain',
        width: null,
        height: null,
        formats: null,
      });
    });

    test('Replacing a non-image with an image sets the image dimensions and formats', async () => {
      const document = await uploadFile('rec.txt');

      expect(document).toMatchObject({ width: null, height: null, formats: null });

      const replaced = await replaceFile(document.id, 'thumbnail_target.png');

      expect(replaced).toMatchObject({
        mime: 'image/png',
        width: expect.any(Number),
        height: expect.any(Number),
        formats: { thumbnail: expect.any(Object) },
      });
      expect(await getFile(document.id)).toMatchObject({
        mime: 'image/png',
        width: replaced.width,
        height: replaced.height,
        formats: { thumbnail: expect.any(Object) },
      });
    });
  });
});
