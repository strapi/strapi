import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  setupApp,
  SUPER_ADMIN,
  type TestApp,
} from '../../helpers';
import { asRq, type Rq } from './utils/rq';

interface Article {
  singularName: string;
  pluralName: string;
  displayName: string;
  attributes: {
    title: {
      type: string;
    };
    price: {
      type: string;
    };
  };
}

interface Entry {
  name: string;
  price: number;
  documentId?: Data.DocumentID;
}

interface Role {
  id?: Data.ID;
  name: string;
  description: string;
  permissions?: Permission[];
}

interface Permission {
  action: string;
  subject: string;
  fields: null;
  conditions: string[];
}

interface User {
  id?: Data.ID;
  firstname: string;
  lastname: string;
  email: string;
  password?: string;
  roles?: Data.ID[];
}

interface TestData {
  models: {
    article: Article;
  };
  entry: Entry;
  role: Role;
  otherRole?: Role;
  permissions: Permission[];
  userPassword: string;
  users: User[];
}

interface Requests {
  public: Rq | null;
  admin: Rq | null;
  [key: string]: Rq | null;
}

describe('Admin Permissions - Conditions', () => {
  let ctx: TestApp;
  const requests: Requests = {
    public: null,
    admin: null,
  };

  const localTestData: TestData = {
    models: {
      article: {
        singularName: 'article',
        pluralName: 'articles',
        displayName: 'Article',
        attributes: {
          title: {
            type: 'string',
          },
          price: {
            type: 'integer',
          },
        },
      },
    },
    entry: {
      name: 'Test Article',
      price: 999,
    },
    role: {
      name: 'foobar',
      description: 'A dummy test role',
    },
    permissions: [
      {
        action: 'plugin::content-manager.explorer.create',
        subject: 'api::article.article',
        fields: null,
        conditions: [],
      },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: 'api::article.article',
        fields: null,
        conditions: ['admin::has-same-role-as-creator'],
      },
      {
        action: 'plugin::content-manager.explorer.delete',
        subject: 'api::article.article',
        fields: null,
        conditions: ['admin::is-creator'],
      },
    ],
    userPassword: 'fooBar42',
    users: [
      { firstname: 'Alice', lastname: 'Foo', email: 'alice.foo@test.com' },
      { firstname: 'Bob', lastname: 'Bar', email: 'bob.bar@test.com' },
      { firstname: 'Charlie', lastname: 'Baz', email: 'charlie.baz@test.com' },
    ],
  };

  const roleCodes = { role: 'foobar', otherRole: 'other-role' };

  const createFixtures = async (): Promise<void> => {
    // Login with admin and init admin tools
    requests.admin = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    requests.public = asRq(createClient(ctx.server));

    // Create the users' auth requests
    const users: User[] = [];

    for (let i = 0; i < localTestData.users.length; i += 1) {
      const userFixture = localTestData.users[i];
      const { user, ...client } = await createAdminClient(ctx.server, {
        email: userFixture.email,
        password: localTestData.userPassword,
      });
      const createdUser = { ...userFixture, id: user.id };

      requests[createdUser.id] = asRq(client);

      users.push(createdUser);
    }

    // Update the local data store
    Object.assign(localTestData, { users });
  };

  const getUserRequest = (idx: number) => requests[localTestData.users[idx].id!]!;
  const getModelName = () => localTestData.models.article.singularName;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-permissions-conditions',
      scaffold(app) {
        scaffoldContentType(app, localTestData.models.article);
      },
      seed: {
        adminRoles: [
          { ...localTestData.role, code: roleCodes.role, permissions: localTestData.permissions },
          { name: 'otherRole', code: roleCodes.otherRole, description: 'Another dummy test role' },
        ],
        adminUsers: [
          SUPER_ADMIN,
          ...localTestData.users.map((userFixture, i) => ({
            ...userFixture,
            password: localTestData.userPassword,
            roles: [i === localTestData.users.length - 1 ? roleCodes.otherRole : roleCodes.role],
          })),
        ],
      },
    });

    await createFixtures();
  });

  afterAll(stopAllServers);

  test('User A can create an entry', async () => {
    const rq = getUserRequest(0);
    const modelName = getModelName();
    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/api::${modelName}.${modelName}`,
      body: localTestData.entry,
    });

    expect(res.statusCode).toBe(201);
    localTestData.entry = res.body.data;
  });

  test('User A can read its entry', async () => {
    const { documentId } = localTestData.entry;
    const modelName = getModelName();
    const rq = getUserRequest(0);
    const res = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/api::${modelName}.${modelName}/${documentId}`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject(localTestData.entry);
  });

  test('User B can read the entry created by user A', async () => {
    const { documentId } = localTestData.entry;
    const modelName = getModelName();
    const rq = getUserRequest(1);
    const editViewRes = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/api::${modelName}.${modelName}/${documentId}`,
    });

    expect(editViewRes.statusCode).toBe(200);
    expect(editViewRes.body.data).toMatchObject(localTestData.entry);

    // The document should also be available in the homepage content manager widgets
    const homepageRecentlyUpdatedRes = await rq({
      method: 'GET',
      url: '/content-manager/homepage/recent-documents?action=update',
    });

    expect(homepageRecentlyUpdatedRes.statusCode).toBe(200);
    expect(homepageRecentlyUpdatedRes.body.data).toHaveLength(1);
    expect(homepageRecentlyUpdatedRes.body.data[0].documentId).toBe(
      editViewRes.body.data.documentId
    );
  });

  test('User C cannot read the entry created by user A', async () => {
    const { documentId } = localTestData.entry;
    const modelName = getModelName();
    const rq = getUserRequest(2);
    const editViewRes = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/api::${modelName}.${modelName}/${documentId}`,
    });

    expect(editViewRes.statusCode).toBe(403);

    // The document should not be available in the homepage content manager widgets
    const homepageRecentlyUpdatedRes = await rq({
      method: 'GET',
      url: '/content-manager/homepage/recent-documents?action=update',
    });

    expect(homepageRecentlyUpdatedRes.statusCode).toBe(200);
    expect(homepageRecentlyUpdatedRes.body.data).toHaveLength(0);
  });

  test('User B cannot delete the entry created by user A', async () => {
    const { documentId } = localTestData.entry;
    const modelName = getModelName();
    const rq = getUserRequest(1);
    const res = await rq({
      method: 'DELETE',
      url: `/content-manager/collection-types/api::${modelName}.${modelName}/${documentId}`,
    });

    expect(res.statusCode).toBe(403);
  });

  test('User A can delete its entry', async () => {
    const { documentId } = localTestData.entry;
    const modelName = getModelName();
    const rq = getUserRequest(0);
    const res = await rq({
      method: 'DELETE',
      url: `/content-manager/collection-types/api::${modelName}.${modelName}/${documentId}`,
    });

    expect(res.statusCode).toBe(200);
  });
});
