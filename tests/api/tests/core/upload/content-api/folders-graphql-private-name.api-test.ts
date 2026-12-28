import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldDependency, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, createClient, setupApp, SUPER_ADMIN } from '../../../helpers';
import { asRq, type Rq } from '../utils/upload-files';

interface Folder {
  id: Data.ID;
  documentId: Data.DocumentID;
}

let rqAdmin: Rq;
let gql: (query: string, variables?: Record<string, unknown>) => ReturnType<Rq>;

const folders: Record<string, Folder> = {};

const createFolder = async (name: string, parent: Data.ID | null = null): Promise<Folder> => {
  const res = await rqAdmin({ method: 'POST', url: '/upload/folders', body: { name, parent } });

  expect(res.statusCode).toBe(201);

  return res.body.data;
};

describe('Upload GraphQL - folders with a private name', () => {
  beforeAll(async () => {
    const { server } = await setupApp({
      name: 'upload-folders-graphql-private-name',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldServerScript(app, path.join(__dirname, 'server/folders-graphql-private-name.js'));
      },
    });
    rqAdmin = asRq(await createAdminClient(server, SUPER_ADMIN));

    const res = await rqAdmin({
      method: 'POST',
      url: '/admin/api-tokens',
      body: { name: 'folders-graphql-private-name', lifespan: null, type: 'full-access' },
    });
    expect(res.statusCode).toBe(201);

    const rq = asRq(createClient(server, { token: res.body.data.accessKey }));
    gql = (query, variables) => rq({ method: 'POST', url: '/graphql', body: { query, variables } });

    folders.root = await createFolder('Private Root');
    folders.child = await createFolder('Private Child', folders.root.id);
  });

  afterAll(stopAllServers);

  test('exposes neither name nor namePath on UploadFolder', async () => {
    const res = await gql(/* GraphQL */ `
      {
        __type(name: "UploadFolder") {
          fields {
            name
          }
        }
      }
    `);

    const fields = res.body.data.__type.fields.map((field: { name: string }) => field.name);

    expect(fields).toEqual(expect.arrayContaining(['documentId', 'path', 'parent']));
    expect(fields).not.toContain('name');
    expect(fields).not.toContain('namePath');
  });

  test.each([
    [
      'uploadFolders',
      /* GraphQL */ `
        query ($documentId: ID!) {
          uploadFolders(filters: { documentId: { eq: $documentId } }) {
            documentId
            namePath
          }
        }
      `,
    ],
    [
      'uploadFolder',
      /* GraphQL */ `
        query ($documentId: ID!) {
          uploadFolder(documentId: $documentId) {
            documentId
            namePath
          }
        }
      `,
    ],
  ])('%s does not leak the folder names through namePath', async (_, query) => {
    const res = await gql(query, { documentId: folders.child.documentId });

    expect(res.body.errors).toEqual([
      expect.objectContaining({ message: expect.stringMatching(/Cannot query field "namePath"/) }),
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/Private (Root|Child)/);
  });
});
