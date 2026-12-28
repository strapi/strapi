import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldDependency, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, createClient, setupApp, SUPER_ADMIN } from '../../../helpers';
import { asRq, fixture, type Rq } from '../utils/upload-files';

interface UploadedFile {
  id: Data.ID;
  documentId: Data.DocumentID;
}

let rq: Rq;
let rqGraphQL: Rq;

const data = {} as { file: UploadedFile };

describe('Upload plugin end to end tests', () => {
  beforeAll(async () => {
    const { server, seeded } = await setupApp({
      name: 'upload-graphql',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
      // The v4 response shape (`data { id attributes }`) these tests query.
      env: { STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE: 'true' },
    });
    rq = asRq(await createAdminClient(server, SUPER_ADMIN));
    rqGraphQL = asRq(createClient(server, { token: seeded.apiTokens[0].accessKey }));

    const res = await rq({
      method: 'POST',
      url: '/upload',
      formData: {
        files: fixture('rec.jpg'),
      },
    });
    expect(res.statusCode).toBe(201);

    data.file = res.body[0];
    data.file.id = `${data.file.id}`;
  });

  afterAll(stopAllServers);

  test('Update file information', async () => {
    const res = await rqGraphQL({
      url: '/graphql',
      method: 'POST',
      body: {
        query: /* GraphQL */ `
          mutation updateFileInfo($id: ID!, $info: FileInfoInput!) {
            updateUploadFile(id: $id, info: $info) {
              data {
                id
                attributes {
                  name
                  alternativeText
                  caption
                }
              }
            }
          }
        `,
        variables: {
          id: data.file.id,
          info: {
            name: 'test name',
            alternativeText: 'alternative text test',
            caption: 'caption test',
          },
        },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      data: {
        updateUploadFile: {
          data: {
            id: data.file.id,
            attributes: {
              name: 'test name',
              alternativeText: 'alternative text test',
              caption: 'caption test',
            },
          },
        },
      },
    });
  });

  test('Delete a file', async () => {
    const res = await rqGraphQL({
      url: '/graphql',
      method: 'POST',
      body: {
        query: /* GraphQL */ `
          mutation removeFile($id: ID!) {
            deleteUploadFile(id: $id) {
              data {
                id
              }
            }
          }
        `,
        variables: {
          id: data.file.id,
        },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      data: {
        deleteUploadFile: {
          data: {
            id: data.file.id,
          },
        },
      },
    });
  });

  test('Delete a file that does not exist', async () => {
    const res = await rqGraphQL({
      url: '/graphql',
      method: 'POST',
      body: {
        query: /* GraphQL */ `
          mutation removeFile($id: ID!) {
            deleteUploadFile(id: $id) {
              data {
                id
              }
            }
          }
        `,
        variables: {
          id: '404',
        },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.errors).toBeUndefined();
    expect(res.body).toMatchObject({
      data: {
        deleteUploadFile: null,
      },
    });
  });

  describe('By documentId', () => {
    let file: UploadedFile;

    beforeAll(async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload',
        formData: {
          files: fixture('rec.jpg'),
        },
      });
      expect(res.statusCode).toBe(201);

      file = res.body[0];
    });

    const updateFileInfo = (id: string) =>
      rqGraphQL({
        url: '/graphql',
        method: 'POST',
        body: {
          query: /* GraphQL */ `
            mutation updateFileInfo($id: ID!, $info: FileInfoInput!) {
              updateUploadFile(id: $id, info: $info) {
                data {
                  id
                  attributes {
                    name
                  }
                }
              }
            }
          `,
          variables: { id, info: { name: 'renamed by documentId' } },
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
                data {
                  id
                }
              }
            }
          `,
          variables: { id },
        },
      });

    test('Update file information by documentId', async () => {
      const res = await updateFileInfo(file.documentId);

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({
        data: {
          updateUploadFile: {
            data: {
              id: `${file.id}`,
              attributes: { name: 'renamed by documentId' },
            },
          },
        },
      });
    });

    test('Update file information with an unknown documentId returns a not found error', async () => {
      const res = await updateFileInfo('unknowndocumentid0000000');

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toBeNull();
      expect(res.body.errors[0]).toMatchObject({
        extensions: {
          code: 'STRAPI_NOT_FOUND_ERROR',
          error: { name: 'NotFoundError' },
        },
      });
    });

    test('Delete a file with an unknown documentId returns null', async () => {
      const res = await removeFile('unknowndocumentid0000000');

      expect(res.statusCode).toBe(200);
      expect(res.body.errors).toBeUndefined();
      expect(res.body).toMatchObject({ data: { deleteUploadFile: null } });
    });

    test('Delete a file by documentId', async () => {
      const res = await removeFile(file.documentId);

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({
        data: { deleteUploadFile: { data: { id: `${file.id}` } } },
      });

      const getRes = await rq({ method: 'GET', url: `/upload/files/${file.id}` });

      expect(getRes.statusCode).toBe(404);
    });
  });
});
