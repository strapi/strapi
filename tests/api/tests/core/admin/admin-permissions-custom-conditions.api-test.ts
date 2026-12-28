import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

const articleUID: UID.ContentType = 'api::article.article';
const categoryUID: UID.ContentType = 'api::category.category';

interface Article {
  title: string;
  price: number;
  documentId?: Data.DocumentID;
}

interface Category {
  name: string;
  id?: Data.ID;
  documentId?: Data.DocumentID;
}

describe('Admin Permissions - Conditions', () => {
  let ctx: TestApp;
  let adminRequest: Client;
  const userRequests: Client[] = [];

  const localTestData = {
    models: {
      article: {
        singularName: 'article',
        pluralName: 'articles',
        displayName: 'Article',
        draftAndPublish: true,
        attributes: {
          title: {
            type: 'string',
          },
          price: {
            type: 'integer',
          },
          category: {
            type: 'relation',
            relation: 'manyToOne',
            target: categoryUID,
          },
        },
      },
      category: {
        singularName: 'category',
        pluralName: 'categories',
        displayName: 'Category',
        draftAndPublish: true,
        attributes: {
          name: {
            type: 'string',
          },
        },
      },
    },
    cheapArticle: {
      title: 'Cheap Article',
      price: 999,
    } as Article,
    expensiveArticle: {
      title: 'Expensive Article',
      price: 1001,
    } as Article,
    categories: [{ name: 'Cheap' }, { name: 'Expensive' }] as Category[],
    role: {
      name: 'foobar',
      description: 'A dummy test role',
    },
    permissions: [
      {
        action: 'plugin::content-manager.explorer.create',
        subject: articleUID,
        fields: null,
        conditions: [],
      },
      {
        action: 'plugin::content-manager.explorer.update',
        subject: articleUID,
        fields: null,
        conditions: ['plugin::test.cheap-article'],
      },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: articleUID,
        fields: null,
        conditions: ['plugin::test.cheap-article'],
      },
      {
        action: 'plugin::content-manager.explorer.delete',
        subject: articleUID,
        fields: null,
        conditions: ['plugin::test.cheap-article'],
      },
      {
        action: 'plugin::content-manager.explorer.publish',
        subject: articleUID,
        fields: null,
        conditions: ['plugin::test.cheap-article'],
      },
    ],
    userPassword: 'fooBar42',
    users: [{ firstname: 'Alice', lastname: 'Foo', email: 'alice.foo@test.com' }],
  };

  const createFixtures = async () => {
    // Login with admin and init admin tools
    adminRequest = await createAdminClient(ctx.server, SUPER_ADMIN);

    // Auth requests of the users that have the foobar role
    for (const { email } of localTestData.users) {
      userRequests.push(
        await createAdminClient(ctx.server, { email, password: localTestData.userPassword })
      );
    }

    // Create categories
    for (const category of localTestData.categories) {
      const res = await adminRequest.post(`/content-manager/collection-types/${categoryUID}`, {
        body: category,
      });
      expect(res.status).toBe(201);
      category.id = res.body.data.id;
      category.documentId = res.body.data.documentId;
    }
  };

  const getUserRequest = (idx: number) => userRequests[idx];

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-permissions-custom-conditions',
      scaffold(app) {
        scaffoldContentType(app, localTestData.models.category);
        scaffoldContentType(app, localTestData.models.article);
        // Registers the custom conditions at bootstrap
        scaffoldServerScript(
          app,
          path.join(__dirname, 'server/admin-permissions-custom-conditions.js')
        );
      },
      seed: {
        // The foobar role, with its permissions
        adminRoles: [
          { ...localTestData.role, code: 'foobar', permissions: localTestData.permissions },
        ],
        // The users with the foobar role
        adminUsers: [
          SUPER_ADMIN,
          ...localTestData.users.map((user) => ({
            ...user,
            password: localTestData.userPassword,
            roles: ['foobar'],
          })),
        ],
      },
    });

    await createFixtures();
  });

  afterAll(stopAllServers);

  test('User can create articles', async () => {
    const rq = getUserRequest(0);

    const res = await rq.post(`/content-manager/collection-types/${articleUID}`, {
      body: { ...localTestData.cheapArticle, category: localTestData.categories[0].documentId },
    });

    const resExpensive = await rq.post(`/content-manager/collection-types/${articleUID}`, {
      body: { ...localTestData.expensiveArticle, category: localTestData.categories[1].documentId },
    });

    expect(res.status).toBe(201);
    expect(resExpensive.status).toBe(201);

    localTestData.cheapArticle.documentId = res.body.data.documentId;
    localTestData.expensiveArticle.documentId = resExpensive.body.data.documentId;
  });

  test('User can read cheap articles', async () => {
    const { documentId } = localTestData.cheapArticle;
    const rq = getUserRequest(0);
    const res = await rq.get(`/content-manager/collection-types/${articleUID}/${documentId}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject(localTestData.cheapArticle);
  });

  test('User cannot read expensive articles', async () => {
    const { documentId } = localTestData.expensiveArticle;
    const rq = getUserRequest(0);
    const res = await rq.get(`/content-manager/collection-types/${articleUID}/${documentId}`);

    expect(res.status).toBe(403);
  });

  test('User can update cheap articles', async () => {
    const { documentId } = localTestData.cheapArticle;
    const rq = getUserRequest(0);
    const res = await rq.put(`/content-manager/collection-types/${articleUID}/${documentId}`, {
      body: { ...localTestData.cheapArticle, title: 'New title' },
    });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ ...localTestData.cheapArticle, title: 'New title' });
    localTestData.cheapArticle.title = 'New title';
  });

  test('User cannot update expensive articles', async () => {
    const { documentId } = localTestData.expensiveArticle;
    const rq = getUserRequest(0);
    const res = await rq.put(`/content-manager/collection-types/${articleUID}/${documentId}`, {
      body: { ...localTestData.expensiveArticle, title: 'New title' },
    });

    expect(res.status).toBe(403);
  });

  test('User can publish cheap articles', async () => {
    const { documentId } = localTestData.cheapArticle;
    const rq = getUserRequest(0);
    const res = await rq.post(
      `/content-manager/collection-types/${articleUID}/${documentId}/actions/publish`,
      { body: { ...localTestData.cheapArticle, category: localTestData.categories[0].documentId } }
    );

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject(localTestData.cheapArticle);
  });

  test('User cannot publish expensive articles', async () => {
    const { documentId } = localTestData.expensiveArticle;
    const rq = getUserRequest(0);
    const res = await rq.post(
      `/content-manager/collection-types/${articleUID}/${documentId}/actions/publish`
    );

    expect(res.status).toBe(403);
  });

  test('User can delete cheap articles', async () => {
    // Create a new cheap draft article
    const { documentId: _documentId, ...cheapArticle } = localTestData.cheapArticle;
    const { status, body } = await adminRequest.post(
      `/content-manager/collection-types/${articleUID}`,
      { body: { ...cheapArticle, category: localTestData.categories[0].documentId } }
    );
    expect(status).toBe(201);

    const rq = getUserRequest(0);
    const res = await rq.delete(
      `/content-manager/collection-types/${articleUID}/${body.data.documentId}`
    );

    expect(res.status).toBe(200);
  });

  test('User cannot delete expensive articles', async () => {
    // Create a new expensive draft article
    const { documentId: _documentId, ...expensiveArticle } = localTestData.expensiveArticle;
    const { status, body } = await adminRequest.post(
      `/content-manager/collection-types/${articleUID}`,
      { body: { ...expensiveArticle, category: localTestData.categories[1].documentId } }
    );
    expect(status).toBe(201);

    const rq = getUserRequest(0);
    const res = await rq.delete(
      `/content-manager/collection-types/${articleUID}/${body.data.documentId}`
    );

    expect(res.status).toBe(403);
  });
});
