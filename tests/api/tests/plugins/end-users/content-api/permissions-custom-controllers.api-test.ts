/**
 * What the Content API does for an end user when a project writes its own controller. A controller
 * that calls the Document Service directly for an `update` or `delete` route is still held to the
 * caller's conditions: the entry is checked before the handler runs (a 404 for an entry that is
 * not theirs), unless the route opts out with `config.entryCheck: false`. A controller that
 * writes through `strapi.contentAPI.permissions.write` gets every check of the core controllers,
 * a create included. API tokens are not held to any of it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scaffoldContentType, stopAllServers, type App } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { bearer, USER_UID } from '../utils/constants';
import { permissionsKit, setupPermissionsApp } from '../utils/content-api-permissions';
import { createRq } from '../utils/content-api-request';
import { emptyTables } from '../utils/end-users-fixtures';
import { owned } from '../utils/permissions';

const PLANK_UID = 'api::plank.plank';
const SHED_UID = 'api::shed.shed';

/** What `ctx.notFound()` sends, and what a document that doesn't exist gets */
const NOT_FOUND = {
  data: null,
  error: { status: 404, name: 'NotFoundError', message: 'Not Found', details: {} },
};

/**
 * A controller whose `update` and `delete` call the Document Service and nothing else, which is
 * what a project does when it overrides them without calling the core action. Its `create` writes
 * through the operation the core gives for it.
 */
const controllerSource = (uid: string) => `'use strict';

const { factories } = require('@strapi/strapi');

const UID = ${JSON.stringify(uid)};

module.exports = factories.createCoreController(UID, ({ strapi }) => ({
  async update(ctx) {
    const entry = await strapi
      .documents(UID)
      .update({ documentId: ctx.params.id, data: ctx.request.body.data });

    ctx.body = { data: entry };
  },

  async delete(ctx) {
    await strapi.documents(UID).delete({ documentId: ctx.params.id });

    ctx.status = 204;
  },

  async create(ctx) {
    const entry = await strapi.contentAPI.permissions.write(ctx.state.auth, UID, {
      action: 'create',
      data: ctx.request.body.data,
    });

    ctx.body = { data: await this.sanitizeOutput(entry, ctx) };
  },
}));
`;

const routerSource = (uid: string, config: string) => `'use strict';

const { factories } = require('@strapi/strapi');

module.exports = factories.createCoreRouter(${JSON.stringify(uid)}${config});
`;

const scaffoldCustomTypes = (app: App) => {
  for (const singularName of ['plank', 'shed']) {
    const uid = scaffoldContentType(app, {
      singularName,
      displayName: singularName,
      attributes: {
        title: { type: 'string' },
        owner: { type: 'relation', relation: 'oneToOne', target: USER_UID },
      },
    });
    const apiDir = path.join(app.dir, 'src', 'api', singularName);

    fs.writeFileSync(path.join(apiDir, 'controllers', `${singularName}.js`), controllerSource(uid));

    // The shed opts out of the check before its update and delete handlers
    if (singularName === 'shed') {
      fs.writeFileSync(
        path.join(apiDir, 'routes', `${singularName}.js`),
        routerSource(
          uid,
          `, {\n  config: {\n    update: { entryCheck: false },\n    delete: { entryCheck: false },\n  },\n}`
        )
      );
    }
  }
};

let ctx: TestApp;

const { rq, data, reset, grant, createSignedInUser } = permissionsKit(() => ctx.server);

const GRANTS = [PLANK_UID, SHED_UID].flatMap((uid) => [
  owned(`${uid}.create`, uid, 'owner'),
  owned(`${uid}.update`, uid, 'owner'),
  owned(`${uid}.delete`, uid, 'owner'),
]);

describe('end-users: a controller of the project, over REST', () => {
  let a: { token: string; documentId: string };
  let b: { token: string; documentId: string };

  const create = (uid: string, title: string, owner: string) =>
    data.documents(uid).create({
      data: { title, owner: { connect: [{ documentId: owner }] } },
    });

  const titleOf = async (uid: string, documentId: string) =>
    (await data.documents(uid).findOne({ documentId }))?.title ?? null;

  beforeAll(async () => {
    ctx = await setupPermissionsApp({
      name: 'permissions-custom-controllers',
      seed: {
        apiTokens: [{ name: 'end-users-custom-controllers-full-access', type: 'full-access' }],
      },
      scaffold: scaffoldCustomTypes,
    });

    await reset();
    await grant(...GRANTS);

    a = await createSignedInUser('custom-a@example.com');
    b = await createSignedInUser('custom-b@example.com');
  });

  afterAll(stopAllServers);

  describe.each([['planks', PLANK_UID]])(
    'an override that writes through the Document Service (%s)',
    (route, uid) => {
      beforeAll(async () => {
        await emptyTables(ctx.server, [uid]);
      });

      it("refuses an update of an entry that is not the caller's with the 404 of the core controllers, and writes nothing", async () => {
        const documentId = (await create(uid, 'b-owned', b.documentId)).documentId as string;

        const res = await rq.put(`/api/${route}/${documentId}`, {
          headers: bearer(a.token),
          body: { data: { title: 'pwned' } },
        });

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual(NOT_FOUND);
        expect(await titleOf(uid, documentId)).toBe('b-owned');
      });

      it("refuses a delete of an entry that is not the caller's, and leaves it in place", async () => {
        const documentId = (await create(uid, 'b-kept', b.documentId)).documentId as string;

        const res = await rq.delete(`/api/${route}/${documentId}`, { headers: bearer(a.token) });

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual(NOT_FOUND);
        expect(await titleOf(uid, documentId)).toBe('b-kept');
      });

      it('lets the caller update and delete their own entry through the same handler', async () => {
        const documentId = (await create(uid, 'mine', a.documentId)).documentId as string;

        const updated = await rq.put(`/api/${route}/${documentId}`, {
          headers: bearer(a.token),
          body: { data: { title: 'edited' } },
        });

        expect(updated.statusCode).toBe(200);
        expect(await titleOf(uid, documentId)).toBe('edited');

        const deleted = await rq.delete(`/api/${route}/${documentId}`, {
          headers: bearer(a.token),
        });

        expect(deleted.statusCode).toBe(204);
        expect(await titleOf(uid, documentId)).toBeNull();
      });

      it("answers 404 for a document that is not there, as for one that is not the caller's", async () => {
        const res = await rq.put(`/api/${route}/does-not-exist`, {
          headers: bearer(a.token),
          body: { data: { title: 'x' } },
        });

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual(NOT_FOUND);
      });
    }
  );

  describe('a route that opts out with entryCheck: false', () => {
    beforeAll(async () => {
      await emptyTables(ctx.server, [SHED_UID]);
    });

    it('runs the handler as written: the project took the check on itself', async () => {
      const documentId = (await create(SHED_UID, 'b-owned', b.documentId)).documentId as string;

      const updated = await rq.put(`/api/sheds/${documentId}`, {
        headers: bearer(a.token),
        body: { data: { title: 'through' } },
      });

      expect(updated.statusCode).toBe(200);
      expect(await titleOf(SHED_UID, documentId)).toBe('through');

      const deleted = await rq.delete(`/api/sheds/${documentId}`, { headers: bearer(a.token) });

      expect(deleted.statusCode).toBe(204);
      expect(await titleOf(SHED_UID, documentId)).toBeNull();
    });
  });

  describe('a create through strapi.contentAPI.permissions.write', () => {
    beforeAll(async () => {
      await emptyTables(ctx.server, [PLANK_UID]);
    });

    it('stamps the caller as the owner of the entry, and answers the entry sanitized for them', async () => {
      const res = await rq.post('/api/planks', {
        headers: bearer(a.token),
        body: { data: { title: 'new' } },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.title).toBe('new');

      const stored = await data.db
        .query(PLANK_UID)
        .findOne({ where: { documentId: res.body.data.documentId }, populate: ['owner'] });

      expect(stored.owner.documentId).toBe(a.documentId);

      // The stamp is the caller's: their own update goes through, another user's does not
      expect(
        (
          await rq.put(`/api/planks/${res.body.data.documentId}`, {
            headers: bearer(a.token),
            body: { data: { title: 'mine' } },
          })
        ).statusCode
      ).toBe(200);
      expect(
        (
          await rq.put(`/api/planks/${res.body.data.documentId}`, {
            headers: bearer(b.token),
            body: { data: { title: 'not mine' } },
          })
        ).statusCode
      ).toBe(404);
    });

    it('refuses a create to a caller whose create permission is not held', async () => {
      await grant(owned(`${SHED_UID}.create`, SHED_UID, 'owner'));

      const res = await rq.post('/api/planks', {
        headers: bearer(a.token),
        body: { data: { title: 'no route permission' } },
      });

      expect(res.statusCode).toBe(403);

      await grant(...GRANTS);
    });
  });

  describe('an API token', () => {
    it('is not held to the conditions: the override writes what it is told to, and nothing is looked up for it', async () => {
      await emptyTables(ctx.server, [PLANK_UID]);

      const [{ accessKey }] = ctx.seeded.apiTokens;
      const asToken = createRq(() => ctx.server, { token: accessKey, prefix: '/api' });
      const documentId = (await create(PLANK_UID, 'b-owned', b.documentId)).documentId as string;

      const updated = await asToken.put(`/planks/${documentId}`, {
        body: { data: { title: 'by token' } },
      });

      expect(updated.statusCode).toBe(200);
      expect(await titleOf(PLANK_UID, documentId)).toBe('by token');

      const deleted = await asToken.delete(`/planks/${documentId}`);

      expect(deleted.statusCode).toBe(204);
      expect(await titleOf(PLANK_UID, documentId)).toBeNull();
    });
  });
});
