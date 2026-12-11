import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldDependency, stopAllServers, type Server } from '@strapi/tests-shared';

import { createAdminClient, createClient, setupApp, SUPER_ADMIN } from '../../../helpers';
import { asRq, type Rq } from '../utils/upload-files';

interface Folder {
  id: Data.ID;
  documentId: Data.DocumentID;
  path: string;
}

type GraphQLRequest = (query: string, variables?: Record<string, unknown>) => ReturnType<Rq>;

let server: Server;
let rqAdmin: Rq;
let gqlFullAccess: GraphQLRequest;

const folders: Record<string, Folder> = {};
let tokenCount = 0;

const FOLDER_FIELDS = /* GraphQL */ `
  documentId
  name
  path
  namePath
  parent {
    documentId
  }
`;

const LIST_FOLDERS = /* GraphQL */ `
  query listFolders($filters: UploadFolderFiltersInput, $pagination: PaginationArg) {
    uploadFolders(filters: $filters, pagination: $pagination, sort: "name:asc") {
      ${FOLDER_FIELDS}
    }
  }
`;

const GET_FOLDER = /* GraphQL */ `
  query getFolder($documentId: ID!) {
    uploadFolder(documentId: $documentId) {
      documentId
      name
    }
  }
`;

const ownFolders = () => ({
  documentId: { in: Object.values(folders).map((folder) => folder.documentId) },
});

const createFolder = async (name: string, parent: Data.ID | null = null): Promise<Folder> => {
  const res = await rqAdmin({ method: 'POST', url: '/upload/folders', body: { name, parent } });

  expect(res.statusCode).toBe(201);

  return res.body.data;
};

const createGraphQLRequest = (token?: string): GraphQLRequest => {
  const rq = asRq(createClient(server, token ? { token } : {}));

  return (query, variables) => rq({ method: 'POST', url: '/graphql', body: { query, variables } });
};

const createTokenGraphQLRequest = async (body: Record<string, unknown>) => {
  const res = await rqAdmin({
    method: 'POST',
    url: '/admin/api-tokens',
    body: { name: `folders-graphql-${tokenCount}`, lifespan: null, ...body },
  });

  expect(res.statusCode).toBe(201);
  tokenCount += 1;

  return createGraphQLRequest(res.body.data.accessKey);
};

const expectForbidden = (res: Awaited<ReturnType<Rq>>) => {
  // A non-null list query nulls `data`, a nullable single query only nulls its field.
  Object.values(res.body.data ?? {}).forEach((value) => expect(value).toBeNull());
  expect(res.body.errors).toEqual([expect.objectContaining({ message: 'Forbidden access' })]);
};

describe('Upload GraphQL - read-only folder queries', () => {
  beforeAll(async () => {
    ({ server } = await setupApp({
      name: 'upload-folders-graphql',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
      },
    }));
    rqAdmin = asRq(await createAdminClient(server, SUPER_ADMIN));
    gqlFullAccess = await createTokenGraphQLRequest({ type: 'full-access' });

    folders.clients = await createFolder('Clients');
    folders.acme = await createFolder('Acme', folders.clients.id);
    folders.year = await createFolder('2026', folders.acme.id);
    folders.archive = await createFolder('Archive');
  });

  afterAll(stopAllServers);

  describe('Permissions', () => {
    test('refuses a request without a token', async () => {
      const gqlPublic = createGraphQLRequest();

      expectForbidden(await gqlPublic(LIST_FOLDERS));
    });

    test('refuses a custom token without the folder permissions', async () => {
      const gql = await createTokenGraphQLRequest({
        type: 'custom',
        permissions: ['plugin::upload.content-api.find'],
      });

      expectForbidden(await gql(LIST_FOLDERS));
      expectForbidden(await gql(GET_FOLDER, { documentId: folders.acme.documentId }));
    });

    test('grants listing and reading one folder separately', async () => {
      const gqlFind = await createTokenGraphQLRequest({
        type: 'custom',
        permissions: ['plugin::upload.folder.find'],
      });
      const gqlFindOne = await createTokenGraphQLRequest({
        type: 'custom',
        permissions: ['plugin::upload.folder.findOne'],
      });
      const one = { documentId: folders.acme.documentId };

      const findList = await gqlFind(LIST_FOLDERS);
      expect(findList.body.errors).toBeUndefined();
      expect(findList.body.data.uploadFolders.map((folder: Folder) => folder.documentId)).toEqual(
        expect.arrayContaining([folders.clients.documentId, folders.acme.documentId])
      );
      expectForbidden(await gqlFind(GET_FOLDER, one));

      expectForbidden(await gqlFindOne(LIST_FOLDERS));
      const findOne = await gqlFindOne(GET_FOLDER, one);
      expect(findOne.body).toEqual({
        data: { uploadFolder: { documentId: folders.acme.documentId, name: 'Acme' } },
      });
    });

    test('needs the list permission to read the parent', async () => {
      const gqlFindOne = await createTokenGraphQLRequest({
        type: 'custom',
        permissions: ['plugin::upload.folder.findOne'],
      });

      const res = await gqlFindOne(
        /* GraphQL */ `
          query getFolder($documentId: ID!) {
            uploadFolder(documentId: $documentId) {
              name
              parent {
                documentId
              }
            }
          }
        `,
        { documentId: folders.acme.documentId }
      );

      expect(res.body.data.uploadFolder).toEqual({ name: 'Acme', parent: null });
      expect(res.body.errors).toEqual([
        expect.objectContaining({ message: 'Forbidden access', path: ['uploadFolder', 'parent'] }),
      ]);
    });
  });

  describe('Schema', () => {
    const getTypeFields = async (
      name: string,
      kind: 'fields' | 'inputFields' = 'fields'
    ): Promise<string[]> => {
      const res = await gqlFullAccess(
        /* GraphQL */ `
          query type($name: String!) {
            __type(name: $name) {
              fields {
                name
              }
              inputFields {
                name
              }
            }
          }
        `,
        { name }
      );

      return res.body.data.__type[kind].map((field: { name: string }) => field.name);
    };

    test('exposes no folder mutation', async () => {
      const mutations = await getTypeFields('Mutation');

      expect(mutations.filter((name) => /folder/i.test(name))).toEqual([]);
    });

    test('exposes the folder fields REST returns, without files, children, pathId or publishedAt', async () => {
      const fields = await getTypeFields('UploadFolder');

      expect(fields).toEqual(
        expect.arrayContaining(['documentId', 'name', 'path', 'namePath', 'parent'])
      );
      expect(fields.filter((name) => /^(files|children|pathId|publishedAt)/.test(name))).toEqual(
        []
      );
    });

    test.each([
      ['uploadFolders', 'files.name'],
      ['uploadFolders', 'children.files.name:desc'],
      ['uploadFolders_connection', 'parent.files.name'],
    ])('%s cannot sort folders by their files (%s)', async (query, sort) => {
      const gqlReadOnly = await createTokenGraphQLRequest({ type: 'read-only' });
      const selection = query === 'uploadFolders' ? 'name' : 'nodes { name }';

      for (const gql of [gqlFullAccess, gqlReadOnly]) {
        const res = await gql(
          /* GraphQL */ `
            query sortFolders($sort: [String]) {
              ${query}(sort: $sort) {
                ${selection}
              }
            }
          `,
          { sort: [sort] }
        );

        expect(res.body.data?.[query] ?? null).toBeNull();
        expect(res.body.errors).toEqual([
          expect.objectContaining({ message: expect.stringMatching(/^Invalid key files/) }),
        ]);
      }
    });

    test('cannot filter folders by their files', async () => {
      const filters = await getTypeFields('UploadFolderFiltersInput', 'inputFields');

      expect(filters).toEqual(expect.arrayContaining(['name', 'path', 'parent']));
      expect(filters).not.toContain('files');
      expect(filters).not.toContain('publishedAt');
    });
  });

  describe('Queries', () => {
    test('lists root folders with a null parent filter', async () => {
      const res = await gqlFullAccess(LIST_FOLDERS, {
        filters: { ...ownFolders(), parent: { documentId: { null: true } } },
      });

      expect(res.body.errors).toBeUndefined();
      expect(res.body.data.uploadFolders).toEqual([
        expect.objectContaining({ name: 'Archive', parent: null }),
        expect.objectContaining({ name: 'Clients', parent: null }),
      ]);
    });

    test('lists the children of a folder', async () => {
      const res = await gqlFullAccess(LIST_FOLDERS, {
        filters: { parent: { documentId: { eq: folders.clients.documentId } } },
      });

      expect(res.body.data.uploadFolders).toEqual([
        expect.objectContaining({
          name: 'Acme',
          parent: { documentId: folders.clients.documentId },
        }),
      ]);
    });

    test('returns both paths of a folder nested three levels deep', async () => {
      const res = await gqlFullAccess(LIST_FOLDERS, {
        filters: { documentId: { eq: folders.year.documentId } },
      });

      expect(res.body.data.uploadFolders).toEqual([
        {
          documentId: folders.year.documentId,
          name: '2026',
          path: folders.year.path,
          namePath: '/Clients/Acme/2026',
          parent: { documentId: folders.acme.documentId },
        },
      ]);
    });

    test('resolves the name path of every folder on a page', async () => {
      const res = await gqlFullAccess(LIST_FOLDERS, {
        filters: { ...ownFolders(), path: { startsWith: folders.clients.path } },
      });

      expect(
        res.body.data.uploadFolders.map(({ namePath }: { namePath: string }) => namePath)
      ).toEqual(['/Clients/Acme/2026', '/Clients/Acme', '/Clients']);
    });

    test('paginates the list', async () => {
      const res = await gqlFullAccess(
        /* GraphQL */ `
          query paginateFolders($filters: UploadFolderFiltersInput) {
            uploadFolders_connection(
              filters: $filters
              pagination: { page: 1, pageSize: 2 }
              sort: "name:asc"
            ) {
              nodes {
                name
              }
              pageInfo {
                page
                pageSize
                pageCount
                total
              }
            }
          }
        `,
        { filters: ownFolders() }
      );

      expect(res.body.data.uploadFolders_connection).toEqual({
        nodes: [{ name: '2026' }, { name: 'Acme' }],
        pageInfo: { page: 1, pageSize: 2, pageCount: 2, total: 4 },
      });
    });
  });
});
