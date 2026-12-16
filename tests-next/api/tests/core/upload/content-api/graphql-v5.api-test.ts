import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldDependency, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, createClient, request, setupApp, SUPER_ADMIN } from '../../../helpers';
import { asRq, fixture, type Rq } from '../utils/upload-files';

interface UploadedFile {
  id: Data.ID;
  documentId: Data.DocumentID;
}

let rq: Rq;
let rqGraphQL: Rq;

const UNKNOWN_DOCUMENT_ID = 'unknowndocumentid0000000';

describe('Upload plugin GraphQL with v4CompatibilityMode disabled', () => {
  beforeAll(async () => {
    const { server, seeded } = await setupApp({
      name: 'upload-graphql-v5',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
    });
    rq = asRq(await createAdminClient(server, SUPER_ADMIN));
    rqGraphQL = asRq(createClient(server, { token: seeded.apiTokens[0].accessKey }));

    const config = await request(server, '/api/tests/config', {
      query: { path: 'plugin::graphql.v4CompatibilityMode' },
    });
    expect(config.body.value).toBe(false);
  });

  afterAll(stopAllServers);

  const uploadFile = async (): Promise<UploadedFile> => {
    const res = await rq({
      method: 'POST',
      url: '/upload',
      formData: {
        files: fixture('rec.jpg'),
      },
    });

    expect(res.statusCode).toBe(201);

    return res.body[0];
  };

  const updateFileInfo = (id: string, name: string) =>
    rqGraphQL({
      url: '/graphql',
      method: 'POST',
      body: {
        query: /* GraphQL */ `
          mutation updateFileInfo($id: ID!, $info: FileInfoInput!) {
            updateUploadFile(id: $id, info: $info) {
              documentId
              name
            }
          }
        `,
        variables: { id, info: { name } },
      },
    });

  const removeFile = (id: string) =>
    rqGraphQL({
      url: '/graphql',
      method: 'POST',
      body: {
        query: /* GraphQL */ `
          mutation removeFile($id: ID!) {
            deleteUploadFile(id: $id) {
              documentId
            }
          }
        `,
        variables: { id },
      },
    });

  describe('updateUploadFile', () => {
    test('Updates a file by documentId', async () => {
      const file = await uploadFile();

      const res = await updateFileInfo(file.documentId, 'renamed by documentId');

      expect(res.statusCode).toBe(200);
      expect(res.body.errors).toBeUndefined();
      expect(res.body).toMatchObject({
        data: {
          updateUploadFile: { documentId: file.documentId, name: 'renamed by documentId' },
        },
      });
    });

    test('Updates a file by numeric id', async () => {
      const file = await uploadFile();

      const res = await updateFileInfo(`${file.id}`, 'renamed by id');

      expect(res.statusCode).toBe(200);
      expect(res.body.errors).toBeUndefined();
      expect(res.body).toMatchObject({
        data: {
          updateUploadFile: { documentId: file.documentId, name: 'renamed by id' },
        },
      });
    });

    test('Returns a not found error for an unknown documentId', async () => {
      const res = await updateFileInfo(UNKNOWN_DOCUMENT_ID, 'never applied');

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toBeNull();
      expect(res.body.errors[0]).toMatchObject({
        extensions: {
          code: 'STRAPI_NOT_FOUND_ERROR',
          error: { name: 'NotFoundError' },
        },
      });
    });
  });

  describe('deleteUploadFile', () => {
    test('Deletes a file by documentId', async () => {
      const file = await uploadFile();

      const res = await removeFile(file.documentId);

      expect(res.statusCode).toBe(200);
      expect(res.body.errors).toBeUndefined();
      expect(res.body).toMatchObject({
        data: { deleteUploadFile: { documentId: file.documentId } },
      });

      const getRes = await rq({ method: 'GET', url: `/upload/files/${file.id}` });

      expect(getRes.statusCode).toBe(404);
    });

    test('Deletes a file by numeric id', async () => {
      const file = await uploadFile();

      const res = await removeFile(`${file.id}`);

      expect(res.statusCode).toBe(200);
      expect(res.body.errors).toBeUndefined();
      expect(res.body).toMatchObject({
        data: { deleteUploadFile: { documentId: file.documentId } },
      });

      const getRes = await rq({ method: 'GET', url: `/upload/files/${file.id}` });

      expect(getRes.statusCode).toBe(404);
    });

    test('Returns null for an unknown documentId', async () => {
      const res = await removeFile(UNKNOWN_DOCUMENT_ID);

      expect(res.statusCode).toBe(200);
      expect(res.body.errors).toBeUndefined();
      expect(res.body).toMatchObject({ data: { deleteUploadFile: null } });
    });
  });
});
