// Coverage for https://github.com/strapi/strapi/issues/26606
//
// `PUT /api/users/:id` (and `POST /api/users`) go through the
// users-permissions user service (`add` / `edit`). This suite has two parts:
//
//  1. "existing behavior" — a regression safety net locking in everything the
//     endpoint already does (scalars, password hashing, relations by numeric
//     id, uniqueness checks, 404, unknown-key handling). These must stay green
//     before and after the fix.
//
//  2. "documentId relation support" — the v5 behavior the issue asks for:
//     updating relation fields using the standard `documentId` connect syntax.
//     These are RED before the fix and GREEN after.

import fs from 'node:fs';
import path from 'node:path';

import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Data } from '@strapi/types';
import {
  documents,
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type App,
} from '@strapi/tests-shared';

import { createContentAPIClient, setupApp, type Client, type TestApp } from '../../../helpers';

let ctx: TestApp;
let rq: Client;

interface Entity {
  id: Data.ID;
  documentId: Data.DocumentID;
}

interface OptIn extends Entity {
  caption: string;
  publishedAt: string | null;
}

interface StoredUser extends Entity {
  username: string;
  email: string;
  password: string;
  role: Entity;
  favoriteArticles: Entity[];
  favoriteArticle: Entity | null;
  optIns: OptIn[];
}

let authenticatedRole: Entity;
let publicRole: Entity;

const articleModel = {
  attributes: {
    title: {
      type: 'string',
    },
    // `favoriteArticles` (oneToMany) on the user
    owner: {
      type: 'relation',
      relation: 'manyToOne',
      target: 'plugin::users-permissions.user',
      inversedBy: 'favoriteArticles',
    },
    // `favoriteArticle` (manyToOne) on the user
    fans: {
      type: 'relation',
      relation: 'oneToMany',
      target: 'plugin::users-permissions.user',
      mappedBy: 'favoriteArticle',
    },
  },
  displayName: 'Article',
  singularName: 'article',
  pluralName: 'articles',
};

const optInModel = {
  attributes: {
    caption: {
      type: 'string',
    },
    // `optIns` (oneToMany) on the user
    user: {
      type: 'relation',
      relation: 'manyToOne',
      target: 'plugin::users-permissions.user',
      inversedBy: 'optIns',
    },
  },
  draftAndPublish: true,
  displayName: 'OptIn',
  singularName: 'opt-in',
  pluralName: 'opt-ins',
};

/** The user's sides of the article and opt-in relations, added by a plugin extension. */
const userRelations = {
  favoriteArticles: {
    type: 'relation',
    relation: 'oneToMany',
    target: 'api::article.article',
    mappedBy: 'owner',
  },
  favoriteArticle: {
    type: 'relation',
    relation: 'manyToOne',
    target: 'api::article.article',
    inversedBy: 'fans',
  },
  optIns: {
    type: 'relation',
    relation: 'oneToMany',
    target: 'api::opt-in.opt-in',
    mappedBy: 'user',
  },
};

const scaffoldUserRelations = (app: App) => {
  const file = path.join(app.dir, 'src', 'extensions', 'users-permissions', 'strapi-server.js');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `'use strict';

module.exports = (plugin) => {
  Object.assign(plugin.contentTypes.user.schema.attributes, ${JSON.stringify(userRelations, null, 2)});
  return plugin;
};
`
  );
};

let userSeq = 0;
const createUser = async (overrides: Record<string, unknown> = {}) => {
  userSeq += 1;
  return queryDb<StoredUser>(ctx.server, 'plugin::users-permissions.user', 'create', {
    data: {
      username: `reluser${userSeq}`,
      email: `reluser${userSeq}@strapi.io`,
      password: 'password123',
      provider: 'local',
      role: authenticatedRole.id,
      ...overrides,
    },
  });
};

const createArticle = (title = 'Article') =>
  queryDb<Entity>(ctx.server, 'api::article.article', 'create', { data: { title } });

const createPublishedOptIn = async () => {
  const optIn = await documents<OptIn>(ctx.server, 'api::opt-in.opt-in', 'create', {
    data: { caption: 'Drafted Opt-In' },
  });

  await documents(ctx.server, 'api::opt-in.opt-in', 'publish', { documentId: optIn.documentId });

  // Keep the draft row different from the published row so tests can prove the populated
  // relation selected the published version rather than the later draft.
  await documents(ctx.server, 'api::opt-in.opt-in', 'update', {
    documentId: optIn.documentId,
    data: { caption: 'Drafted Opt-In Modified' },
  });

  const publishedOptIn = await documents<OptIn>(ctx.server, 'api::opt-in.opt-in', 'findFirst', {
    status: 'published',
    filters: { documentId: optIn.documentId },
  });

  return publishedOptIn;
};

const readUser = (id: Data.ID) =>
  queryDb<StoredUser>(ctx.server, 'plugin::users-permissions.user', 'findOne', {
    where: { id },
    populate: ['favoriteArticles', 'favoriteArticle', 'role', 'optIns'],
  });

const putUser = (id: Data.ID, body: Record<string, unknown>) => rq.put(`/users/${id}`, { body });

describe('U&P users REST relation handling (issue 26606)', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'up-user-update-relations',
      scaffold(app) {
        scaffoldContentType(app, articleModel);
        scaffoldContentType(app, optInModel);
        scaffoldUserRelations(app);
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });
    rq = createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });

    authenticatedRole = await queryDb<Entity>(
      ctx.server,
      'plugin::users-permissions.role',
      'findOne',
      { where: { type: 'authenticated' } }
    );
    publicRole = await queryDb<Entity>(ctx.server, 'plugin::users-permissions.role', 'findOne', {
      where: { type: 'public' },
    });
  });

  afterAll(stopAllServers);

  describe('existing behavior (regression safety net)', () => {
    test('POST /users creates a user (201) with role populated and hashed password', async () => {
      const payload = {
        username: 'created_user',
        email: 'created_user@strapi.io',
        password: 'password123',
        role: authenticatedRole.id,
      };

      const res = await rq.post('/users', { body: payload });

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        username: payload.username,
        email: payload.email,
        role: { id: authenticatedRole.id },
      });

      const dbUser = await queryDb<StoredUser>(
        ctx.server,
        'plugin::users-permissions.user',
        'findOne',
        { where: { email: payload.email } }
      );
      expect(bcrypt.compareSync(payload.password, dbUser.password)).toBe(true);
    });

    test('PUT updates a scalar field without touching the password', async () => {
      const user = await createUser();
      const before = await readUser(user.id);

      const res = await putUser(user.id, { username: 'renamed_user' });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.username).toBe('renamed_user');
      expect(after.password).toBe(before.password);
    });

    test('PUT re-hashes the password when it is changed', async () => {
      const user = await createUser();
      const before = await readUser(user.id);

      const res = await putUser(user.id, { password: 'newpassword123' });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.password).not.toBe(before.password);
      expect(bcrypt.compareSync('newpassword123', after.password)).toBe(true);
    });

    test('PUT changes the role by numeric id', async () => {
      const user = await createUser();

      const res = await putUser(user.id, { role: publicRole.id });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.role.id).toBe(publicRole.id);
    });

    test('PUT connects a oneToMany relation by numeric id', async () => {
      const user = await createUser();
      const article = await createArticle('numeric connect');

      const res = await putUser(user.id, { favoriteArticles: { connect: [article.id] } });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.favoriteArticles).toHaveLength(1);
      expect(after.favoriteArticles[0].id).toBe(article.id);
    });

    test('PUT disconnects a oneToMany relation by numeric id', async () => {
      const article = await createArticle('numeric disconnect');
      const user = await createUser({ favoriteArticles: { connect: [article.id] } });

      const res = await putUser(user.id, { favoriteArticles: { disconnect: [article.id] } });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.favoriteArticles).toHaveLength(0);
    });

    test('PUT sets a oneToMany relation by numeric id', async () => {
      const articleA = await createArticle('numeric set A');
      const articleB = await createArticle('numeric set B');
      const user = await createUser({ favoriteArticles: { connect: [articleA.id] } });

      const res = await putUser(user.id, { favoriteArticles: { set: [articleB.id] } });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.favoriteArticles).toHaveLength(1);
      expect(after.favoriteArticles[0].id).toBe(articleB.id);
    });

    test('PUT connects a manyToOne relation by numeric id', async () => {
      const user = await createUser();
      const article = await createArticle('numeric manyToOne');

      const res = await putUser(user.id, { favoriteArticle: { connect: [article.id] } });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.favoriteArticle).not.toBeNull();
      expect(after.favoriteArticle!.id).toBe(article.id);
    });

    test('PUT on an unknown user returns 404', async () => {
      const res = await putUser(99999999, { username: 'whatever' });
      expect(res.status).toBe(404);
    });

    test('PUT rejects a duplicate email', async () => {
      const userA = await createUser();
      const userB = await createUser();

      const res = await putUser(userB.id, { email: userA.email });

      expect(res.status).toBe(400);
    });

    test('PUT rejects a duplicate username', async () => {
      const userA = await createUser();
      const userB = await createUser();

      const res = await putUser(userB.id, { username: userA.username });

      expect(res.status).toBe(400);
    });

    test('PUT silently ignores an unrecognized field (200, no-op)', async () => {
      const user = await createUser();
      const before = await readUser(user.id);

      const res = await putUser(user.id, { thisFieldDoesNotExist: 'value' });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.username).toBe(before.username);
      expect(after.email).toBe(before.email);
      expect(after).not.toHaveProperty('thisFieldDoesNotExist');
    });

    // Regression guard for https://github.com/strapi/strapi/pull/26101
    //
    // Before #26101 an unrecognized attribute carrying a relation-style
    // `documentId` connect payload was silently dropped (200, no-op). #26101
    // tightened numeric validation, which turned this same payload into a 500
    // because the bogus value reached the DB layer. Routing the user service
    // through the Document Service restores the original 200/no-op: unknown
    // attributes are never traversed as relations, so nothing is written and a
    // valid relation is left untouched.
    test('PUT silently ignores an unknown relation-looking attribute (200, no-op)', async () => {
      const article = await createArticle('unknown relation noop');
      const user = await createUser({ favoriteArticles: { connect: [article.id] } });

      const res = await putUser(user.id, {
        notARealRelation: { connect: [article.documentId] },
      });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      // the unknown key is ignored and the real relation is left as-is
      expect(after).not.toHaveProperty('notARealRelation');
      expect(after.favoriteArticles).toHaveLength(1);
      expect(after.favoriteArticles[0].id).toBe(article.id);
    });
  });

  describe('documentId relation support (expected after fix)', () => {
    test('PUT connects a oneToMany relation by documentId', async () => {
      const user = await createUser();
      const article = await createArticle('docId connect');

      const res = await putUser(user.id, { favoriteArticles: { connect: [article.documentId] } });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.favoriteArticles).toHaveLength(1);
      expect(after.favoriteArticles[0].documentId).toBe(article.documentId);
    });

    test('PUT sets a oneToMany relation by documentId', async () => {
      const articleA = await createArticle('docId set A');
      const articleB = await createArticle('docId set B');
      const user = await createUser({ favoriteArticles: { connect: [articleA.id] } });

      const res = await putUser(user.id, { favoriteArticles: { set: [articleB.documentId] } });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.favoriteArticles).toHaveLength(1);
      expect(after.favoriteArticles[0].documentId).toBe(articleB.documentId);
    });

    test('PUT disconnects a oneToMany relation by documentId', async () => {
      const article = await createArticle('docId disconnect');
      const user = await createUser({ favoriteArticles: { connect: [article.id] } });

      const res = await putUser(user.id, {
        favoriteArticles: { disconnect: [article.documentId] },
      });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.favoriteArticles).toHaveLength(0);
    });

    test('PUT connects a manyToOne relation by documentId', async () => {
      const user = await createUser();
      const article = await createArticle('docId manyToOne');

      const res = await putUser(user.id, { favoriteArticle: { connect: [article.documentId] } });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.favoriteArticle).not.toBeNull();
      expect(after.favoriteArticle!.documentId).toBe(article.documentId);
    });

    test('PUT connects a manyToOne relation by documentId shorthand', async () => {
      const user = await createUser();
      const article = await createArticle('docId manyToOne shorthand');

      const res = await putUser(user.id, { favoriteArticle: article.documentId });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.favoriteArticle).not.toBeNull();
      expect(after.favoriteArticle!.documentId).toBe(article.documentId);
    });

    test('Document Service connects a users-permissions user to a published DP target', async () => {
      const user = await createUser();
      const optIn = await createPublishedOptIn();

      const updatedUser = await documents<StoredUser>(
        ctx.server,
        'plugin::users-permissions.user',
        'update',
        {
          documentId: user.documentId,
          data: {
            optIns: {
              connect: {
                documentId: optIn.documentId,
                status: 'published',
              },
            },
          },
          populate: 'optIns',
        }
      );

      expect(updatedUser.optIns).toHaveLength(1);
      expect(updatedUser.optIns[0]).toMatchObject({
        id: optIn.id,
        documentId: optIn.documentId,
        caption: 'Drafted Opt-In',
        publishedAt: expect.any(String),
      });
    });

    test('PUT connects a users-permissions user to a published DP target', async () => {
      const user = await createUser();
      const optIn = await createPublishedOptIn();

      const res = await putUser(user.id, {
        optIns: {
          connect: {
            documentId: optIn.documentId,
            status: 'published',
          },
        },
      });

      expect(res.status).toBe(200);

      const after = await readUser(user.id);
      expect(after.optIns).toHaveLength(1);
      expect(after.optIns[0]).toMatchObject({
        id: optIn.id,
        documentId: optIn.documentId,
        caption: 'Drafted Opt-In',
        publishedAt: expect.any(String),
      });
    });
  });

  // Follow-up to https://github.com/strapi/strapi/issues/24343 — the `role`
  // relation carried its own numeric-only validation gate, so unlike every other
  // relation it could not be referenced by `documentId` (nor via the longhand
  // connect/disconnect object) at the REST boundary. These lock in full parity.
  describe('role relation by documentId + longhand', () => {
    const postUser = (body: Record<string, unknown>) => rq.post('/users', { body });
    let roleSeq = 0;
    const uniqueUser = () => {
      roleSeq += 1;
      return {
        username: `roleuser${roleSeq}`,
        email: `roleuser${roleSeq}@strapi.io`,
        password: 'password123',
      };
    };

    test('POST /users sets the role by documentId shorthand', async () => {
      const res = await postUser({ ...uniqueUser(), role: authenticatedRole.documentId });

      expect(res.status).toBe(201);
      expect(res.body.role.id).toBe(authenticatedRole.id);
    });

    test('POST /users sets the role via longhand connect by documentId', async () => {
      const res = await postUser({
        ...uniqueUser(),
        role: { connect: [{ documentId: publicRole.documentId }] },
      });

      expect(res.status).toBe(201);
      expect(res.body.role.id).toBe(publicRole.id);
    });

    test('PUT changes the role by documentId shorthand', async () => {
      const user = await createUser();

      const res = await putUser(user.id, { role: publicRole.documentId });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.role.id).toBe(publicRole.id);
    });

    test('PUT changes the role via longhand connect by documentId', async () => {
      const user = await createUser();

      const res = await putUser(user.id, {
        role: { connect: [{ documentId: publicRole.documentId }] },
      });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.role.id).toBe(publicRole.id);
    });

    test('PUT changes the role via longhand connect by numeric id', async () => {
      const user = await createUser();

      const res = await putUser(user.id, { role: { connect: [{ id: publicRole.id }] } });

      expect(res.status).toBe(200);
      const after = await readUser(user.id);
      expect(after.role.id).toBe(publicRole.id);
    });

    test('PUT rejects disconnecting the last role (must keep a role)', async () => {
      const user = await createUser();

      const res = await putUser(user.id, {
        role: { connect: [], disconnect: [{ documentId: authenticatedRole.documentId }] },
      });

      expect(res.status).toBe(400);
    });

    describe('invalid role relation input', () => {
      test('POST /users rejects an empty role object', async () => {
        const res = await postUser({ ...uniqueUser(), role: {} });

        expect(res.status).toBe(400);
      });

      test('POST /users rejects a connect entry with neither id nor documentId', async () => {
        const res = await postUser({
          ...uniqueUser(),
          role: { connect: [{}] },
        });

        expect(res.status).toBe(400);
      });

      test('PUT rejects a connect entry with neither id nor documentId', async () => {
        const user = await createUser();

        const res = await putUser(user.id, { role: { connect: [{}] } });

        expect(res.status).toBe(400);
      });
    });
  });
});
