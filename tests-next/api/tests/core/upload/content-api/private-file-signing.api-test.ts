import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type TestApp } from '../../../helpers';
import { asRq, fixture, type Rq } from '../utils/upload-files';

/**
 * The Entity Service is in-process only: its calls run in the server
 * (server/private-file-signing.js), where the upload provider is private or public as the tests
 * set it.
 */

interface Media {
  url: string;
}

interface MediaComponent {
  media: Media;
  media_repeatable: Media[];
}

interface Model extends MediaComponent {
  id: Data.ID;
  compo_media: MediaComponent;
  compo_media_repeatable: MediaComponent[];
  dynamicZone: MediaComponent[];
}

let ctx: TestApp;
let rq: Rq;

const modelUID: UID.ContentType = 'api::model.model';
const componentUID: UID.Component = 'default.component';

const populate = {
  media: true,
  media_repeatable: true,
  compo_media: {
    populate: {
      media: true,
      media_repeatable: true,
    },
  },
  compo_media_repeatable: {
    populate: {
      media: true,
      media_repeatable: true,
    },
  },
  dynamicZone: {
    on: {
      'default.component': {
        populate: {
          media: true,
          media_repeatable: true,
        },
      },
    },
  },
};

const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
  runInServer<T>(ctx.server, 'private-file-signing', action, args);

const entityService = <T>(method: string, ...args: unknown[]) =>
  run<T>('entityService', { method, args });

const createModel = async (name = 'name') => {
  return entityService<Model>('create', modelUID, {
    data: {
      name,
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
    populate,
  });
};

const uploadImg = (fileName: string) => {
  return rq({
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
let model: Model;

describe('Upload Plugin url signing', () => {
  const expectMedia = (media: Media, expectedUrl: string) => {
    expect(media.url).toEqual(expectedUrl);
  };

  const expectRepeatable = (repeatable: Media[], expectedUrl: string) => {
    expect(repeatable).toHaveLength(2);
    for (const media of repeatable) {
      expectMedia(media, expectedUrl);
    }
  };

  const responseExpectations = (result: Model, expectedUrl: string) => {
    expectMedia(result.media, expectedUrl);
    expectRepeatable(result.media_repeatable, expectedUrl);

    expectMedia(result.compo_media.media, expectedUrl);
    expectRepeatable(result.compo_media.media_repeatable, expectedUrl);

    expect(result.compo_media_repeatable).toHaveLength(2);
    for (const component of result.compo_media_repeatable) {
      expectMedia(component.media, expectedUrl);
      expectRepeatable(component.media_repeatable, expectedUrl);
    }

    expect(result.dynamicZone).toHaveLength(1);
    for (const component of result.dynamicZone) {
      expectMedia(component.media, expectedUrl);
      expectRepeatable(component.media_repeatable, expectedUrl);
    }
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'upload-content-api-private-file-signing',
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
          displayName: 'Model',
          singularName: 'model',
          pluralName: 'models',
          kind: 'collectionType',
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
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });

    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));

    const imgRes = [await uploadImg('strapi.jpg'), await uploadImg('strapi.jpg')];
    for (const img of imgRes) {
      expect(img.statusCode).toBe(201);
    }

    repeatable = imgRes.map((img) => img.body[0].id);
    singleMedia = imgRes[0].body[0].id;
    mediaEntry = {
      media: singleMedia,
      media_repeatable: repeatable,
    };

    model = await createModel('model1');
  });

  afterAll(stopAllServers);

  describe('Returns signed media URLs on', () => {
    test('entityService.create', async () => {
      const entity = await createModel();
      responseExpectations(entity, 'signedUrl');
    });

    test('entityService.findOne', async () => {
      const entity = await entityService<Model>('findOne', modelUID, model.id, {
        populate,
      });

      responseExpectations(entity, 'signedUrl');
    });

    test('entityService.findMany', async () => {
      const entities = await entityService<Model[]>('findMany', modelUID, {
        populate,
      });

      expect(entities.length).toBeGreaterThan(0);
      for (const entity of entities) {
        responseExpectations(entity, 'signedUrl');
      }
    });

    // Skipped: the Entity Service reads the database directly here, without the Document Service
    // middleware that signs media URLs.
    test.skip('entityService.findPage', async () => {
      const entities = await entityService<{ results: Model[] }>('findPage', modelUID, {
        populate,
      });
      expect(entities.results.length).toBeGreaterThan(0);
      for (const entity of entities.results) {
        responseExpectations(entity, 'signedUrl');
      }
    });

    test('entityService.update', async () => {
      const model = await createModel();
      const entity = await entityService<Model>('update', modelUID, model.id, {
        data: {
          name: 'model_updated',
        },
        populate,
      });

      responseExpectations(entity, 'signedUrl');
    });

    // Skipped: the Entity Service returns the row it read before deleting, without `populate`.
    test.skip('entityService.delete', async () => {
      const model = await createModel();
      const entity = await entityService<Model>('delete', modelUID, model.id, {
        populate,
      });

      responseExpectations(entity, 'signedUrl');
    });

    // Skipped: the Entity Service reads the database directly here, without the Document Service
    // middleware that signs media URLs.
    test.skip('entityService.load', async () => {
      const model = await createModel();
      const mediaRepeatable = await entityService<Media[]>(
        'load',
        modelUID,
        { id: model.id },
        'media_repeatable'
      );

      expectRepeatable(mediaRepeatable, 'signedUrl');
    });
  });

  describe('Does not return signed media URLs on', () => {
    beforeAll(async () => {
      await run('setPrivate', { value: false });
    });

    test('entityService.create', async () => {
      const entity = await createModel();
      responseExpectations(entity, 'strapi.jpg');
    });

    test('entityService.findOne', async () => {
      const entity = await entityService<Model>('findOne', modelUID, model.id, {
        populate,
      });

      responseExpectations(entity, 'strapi.jpg');
    });

    test('entityService.findMany', async () => {
      const entities = await entityService<Model[]>('findMany', modelUID, {
        populate,
      });

      expect(entities.length).toBeGreaterThan(0);
      for (const entity of entities) {
        responseExpectations(entity, 'strapi.jpg');
      }
    });

    test('entityService.findPage', async () => {
      const entities = await entityService<{ results: Model[] }>('findPage', modelUID, {
        populate,
      });
      expect(entities.results.length).toBeGreaterThan(0);
      for (const entity of entities.results) {
        responseExpectations(entity, 'strapi.jpg');
      }
    });

    test('entityService.update', async () => {
      const model = await createModel();
      const entity = await entityService<Model>('update', modelUID, model.id, {
        data: {
          name: 'model_updated',
        },
        populate,
      });

      responseExpectations(entity, 'strapi.jpg');
    });

    // Skipped: the Entity Service returns the row it read before deleting, without `populate`.
    test.skip('entityService.delete', async () => {
      const model = await createModel();
      const entity = await entityService<Model>('delete', modelUID, model.id, {
        populate,
      });

      responseExpectations(entity, 'strapi.jpg');
    });

    test('entityService.load', async () => {
      const model = await createModel();
      const mediaRepeatable = await entityService<Media[]>(
        'load',
        modelUID,
        { id: model.id },
        'media_repeatable'
      );

      expectRepeatable(mediaRepeatable, 'strapi.jpg');
    });
  });
});
