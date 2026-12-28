import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/upload-files';

let ctx: TestApp;
let rq: Rq;
// Authenticated as a role holding `plugin::upload.read` but NOT
// `plugin::upload.settings.read` — the shape of the default Editor and Author
// roles.
let rqUploadReader: Rq;
// Authenticated as a role holding no upload permissions at all.
let rqNoUpload: Rq;

const uploadReaderUser = {
  email: 'upload-reader@user.io',
  password: 'UploadReader123',
  firstname: 'Upload',
  lastname: 'Reader',
  roles: ['upload-reader-role'],
};

const uploadReaderRole = {
  name: 'upload-reader-role',
  code: 'upload-reader-role',
  description: '',
  permissions: [{ action: 'plugin::upload.read' }],
};

const noUploadUser = {
  email: 'no-upload@user.io',
  password: 'NoUpload123',
  firstname: 'No',
  lastname: 'Upload',
  roles: ['no-upload-role'],
};

const noUploadRole = {
  name: 'no-upload-role',
  code: 'no-upload-role',
  description: '',
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-settings',
    scaffold(app) {
      scaffoldContentType(app, {
        displayName: 'Dog',
        singularName: 'dog',
        pluralName: 'dogs',
        kind: 'collectionType',
        attributes: {
          profilePicture: {
            type: 'media',
          },
        },
      });
    },
    seed: {
      adminRoles: [uploadReaderRole, noUploadRole],
      adminUsers: [SUPER_ADMIN, uploadReaderUser, noUploadUser],
    },
  });
});

afterAll(stopAllServers);

describe('Settings', () => {
  beforeAll(async () => {
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    rqUploadReader = asRq(await createAdminClient(ctx.server, uploadReaderUser));
    rqNoUpload = asRq(await createAdminClient(ctx.server, noUploadUser));
  });

  describe('GET /upload/settings => Get settings for an environment', () => {
    test('Returns the settings', async () => {
      const res = await rq({ method: 'GET', url: '/upload/settings' });

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        data: {
          autoOrientation: false,
          sizeOptimization: true,
          responsiveDimensions: true,
          aiMetadata: true,
          aiMetadataAvailable: false,
          // Read-only echo of the app config, defaulting to 1 (sequential).
          concurrentUploadRequests: 1,
        },
      });
    });

    test('Returns the settings to a role with `upload.read` but not `settings.read`', async () => {
      // `concurrentUploadRequests` drives upload parallelism and `aiMetadata`
      // gates the AI metadata phase, so a 403 here degrades the library.
      const res = await rqUploadReader({ method: 'GET', url: '/upload/settings' });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toMatchObject({
        aiMetadata: expect.any(Boolean),
        concurrentUploadRequests: 1,
      });
    });

    test('403 response when the role has no upload permissions', async () => {
      const res = await rqNoUpload({ method: 'GET', url: '/upload/settings' });

      expect(res.statusCode).toBe(403);
    });
  });

  describe('PUT /upload/settings/:environment', () => {
    test('403 response when a role with `upload.read` but not `settings.read` updates the settings', async () => {
      // Opening up the read must not let an Editor change settings project-wide.
      const res = await rqUploadReader({
        method: 'PUT',
        url: '/upload/settings',
        body: {
          sizeOptimization: false,
          responsiveDimensions: false,
        },
      });

      expect(res.statusCode).toBe(403);
    });

    test('Updates an environment config correctly', async () => {
      const updateRes = await rq({
        method: 'PUT',
        url: '/upload/settings',
        body: {
          sizeOptimization: true,
          responsiveDimensions: true,
        },
      });

      expect(updateRes.statusCode).toBe(200);
      expect(updateRes.body).toEqual({
        data: {
          sizeOptimization: true,
          responsiveDimensions: true,
          // Omitted from the body, so the schema defaults are stored.
          autoOrientation: false,
          aiMetadata: true,
        },
      });

      const getRes = await rq({ method: 'GET', url: '/upload/settings' });

      expect(getRes.statusCode).toBe(200);
      expect(getRes.body).toEqual({
        data: {
          sizeOptimization: true,
          responsiveDimensions: true,
          autoOrientation: false,
          aiMetadata: true,
          aiMetadataAvailable: false,
          // Read-only echo of the app config, appended to every GET response.
          concurrentUploadRequests: 1,
        },
      });
    });

    test('resets an omitted autoOrientation to false over a stored true', async () => {
      const enableRes = await rq({
        method: 'PUT',
        url: '/upload/settings',
        body: { sizeOptimization: true, responsiveDimensions: true, autoOrientation: true },
      });

      expect(enableRes.statusCode).toBe(200);
      expect(enableRes.body.data.autoOrientation).toBe(true);

      const updateRes = await rq({
        method: 'PUT',
        url: '/upload/settings',
        body: { sizeOptimization: true, responsiveDimensions: true },
      });

      expect(updateRes.statusCode).toBe(200);
      expect(updateRes.body.data.autoOrientation).toBe(false);

      const getRes = await rq({ method: 'GET', url: '/upload/settings' });

      expect(getRes.statusCode).toBe(200);
      expect(getRes.body.data.autoOrientation).toBe(false);
    });

    test('strips the read-only concurrentUploadRequests echo from a PUT instead of persisting it', async () => {
      // The legacy Settings page seeds its form from GET (which now echoes
      // concurrentUploadRequests) and PUTs the whole payload back. That echo
      // must never be written to the store.
      const updateRes = await rq({
        method: 'PUT',
        url: '/upload/settings',
        body: {
          sizeOptimization: true,
          responsiveDimensions: true,
          concurrentUploadRequests: 4,
        },
      });

      expect(updateRes.statusCode).toBe(200);
      expect(updateRes.body.data).not.toHaveProperty('concurrentUploadRequests');

      const getRes = await rq({ method: 'GET', url: '/upload/settings' });

      // GET still echoes the config value (1), not the 4 that was PUT — proving
      // it was stripped, not persisted.
      expect(getRes.body.data.concurrentUploadRequests).toBe(1);
    });
  });
});
