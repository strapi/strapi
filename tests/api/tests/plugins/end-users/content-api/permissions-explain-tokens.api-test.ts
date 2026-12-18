/**
 * Explain mode and API tokens, over REST. Explain mode names, in a header and in `meta.permissions`,
 * the field a role stripped and the condition that narrowed a list, with the role each came from and
 * never a parameter; it is off in production and never sent to a token. An end user is held to the
 * rules of the plugin and an API token is not: it keeps the route-level permission it was created
 * with, whatever the roles say. The strategy is in `permissions-strategy`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { bearer } from '../utils/constants';
import {
  debugCalls,
  permissionsKit,
  restoreDebug,
  setExplain,
  setupPermissionsApp,
  spyDebug,
} from '../utils/content-api-permissions';
import { createRq, type Res } from '../utils/content-api-request';
import { setRolePermissions } from '../utils/end-users-fixtures';
import { ARTICLE_UID, NOTE_UID } from '../utils/fixtures';
import { IS_OWNER, owned, unconditioned } from '../utils/permissions';

const HEADER = 'x-strapi-permissions-explain';

let ctx: TestApp;

const { rq, data, reset, grant, createSignedInUser } = permissionsKit(() => ctx.server);

const as = (token: string) => createRq(() => ctx.server, { token, prefix: '/api' });

describe('end-users: the Content API rules, over REST', () => {
  beforeAll(async () => {
    ctx = await setupPermissionsApp({
      name: 'permissions-explain-tokens',
      // For the API tokens describe, in the order it reads them
      seed: {
        apiTokens: [
          {
            name: 'end-users-permissions-test-custom',
            type: 'custom',
            permissions: ['api::article.article.find'],
          },
          { name: 'end-users-permissions-test-read-only', type: 'read-only' },
          { name: 'end-users-permissions-test-full-access', type: 'full-access' },
        ],
      },
    });
  });

  afterAll(stopAllServers);

  describe('explain mode', () => {
    const NOTE_FIELDS = ['title', 'body', 'owner', 'folder'];

    let a: { token: string; documentId: string };

    const get = (url: string, token: string | null = a.token) =>
      rq.get(url, token === null ? {} : { headers: bearer(token) });

    const explained = (res: Res): Array<Record<string, unknown>> => JSON.parse(res.headers[HEADER]);

    /** Authenticated: the caller's own notes with every field but `secret`. Public: every note. */
    const grantNotes = () =>
      grant(owned(`${NOTE_UID}.find`, NOTE_UID, 'owner', { fields: NOTE_FIELDS }));

    beforeAll(async () => {
      await reset();
      await setRolePermissions(ctx.server, 'public', [
        unconditioned(`${NOTE_UID}.find`, NOTE_UID, { fields: NOTE_FIELDS }),
      ]);
      await grantNotes();

      a = await createSignedInUser('explain-a@example.com');

      await data.documents(NOTE_UID).create({
        data: {
          title: 'first',
          body: 'text',
          secret: 'hidden',
          owner: { connect: [{ documentId: a.documentId }] },
        },
      });
    });

    it('names a stripped field and the condition that narrowed the list, with the role each came from and never a parameter, for a signed-in user and for Public', async () => {
      const res = await get('/api/notes');

      expect(res.statusCode).toBe(200);
      expect(explained(res)).toContainEqual(
        expect.objectContaining({
          kind: 'field-removed',
          uid: NOTE_UID,
          path: 'secret',
          roles: ['Authenticated'],
        })
      );
      expect(explained(res)).toContainEqual({
        kind: 'condition-applied',
        uid: NOTE_UID,
        action: 'find',
        at: 'root',
        conditions: [IS_OWNER],
        roles: ['Authenticated'],
      });
      expect(res.headers[HEADER]).not.toContain('params');

      const anonymous = await get('/api/notes', null);

      expect(anonymous.statusCode).toBe(200);
      expect(explained(anonymous)).toContainEqual(
        expect.objectContaining({ kind: 'field-removed', path: 'secret', roles: ['Public'] })
      );
    });

    it('adds meta.permissions with ?explain=true, the same as the header, and none without it', async () => {
      const res = await get('/api/notes?explain=true');

      expect(res.statusCode).toBe(200);
      expect(res.body.meta.permissions).toEqual(explained(res));
      expect(res.body.meta.pagination).toBeDefined();

      expect((await get('/api/notes')).body.meta.permissions).toBeUndefined();
    });

    it('marks a route that skipped the checks as route-only, and sends an empty list when the checks ran and changed nothing', async () => {
      const route = await get('/api/end-users/permissions/me');

      expect(route.statusCode).toBe(200);
      expect(explained(route)).toEqual([
        { kind: 'route-only', route: 'plugin::end-users.permissions.forCaller' },
      ]);

      // Unconditioned and every field: nothing to remove or narrow
      await grant(unconditioned(`${NOTE_UID}.find`, NOTE_UID));

      try {
        const res = await get('/api/notes');

        expect(res.statusCode).toBe(200);
        expect(explained(res).filter(({ kind }) => kind !== 'route-only')).toEqual([]);
      } finally {
        await grantNotes();
      }
    });

    it('sends nothing extra in production, logs the same entries at debug level, and sends the header again once autoReload is on', async () => {
      await spyDebug(ctx.server);

      // Both are read on each request, so the server is switched to production for this test and
      // back; what they were is what the server has (`strapi develop`, with the option on)
      const before = await setExplain(ctx.server, { autoReload: false, explain: false });

      try {
        const res = await get('/api/notes?explain=true');

        expect(res.statusCode).toBe(200);
        expect(res.headers[HEADER]).toBeUndefined();
        expect(res.body.meta.permissions).toBeUndefined();
        expect(await debugCalls(ctx.server)).toContainEqual(
          expect.stringContaining('"kind":"field-removed"')
        );

        await setExplain(ctx.server, { autoReload: true, explain: false });

        expect((await get('/api/notes')).headers[HEADER]).toBeDefined();
      } finally {
        await restoreDebug(ctx.server);
        await setExplain(ctx.server, {
          autoReload: before.autoReload ?? true,
          explain: before.explain ?? true,
        });
      }
    });
  });

  describe('API tokens', () => {
    /**
     * An end user is held to the rules of the plugin and an API token is not: it keeps the
     * route-level permission it was created with, the whole of it, whatever the roles say.
     * Authenticated here hides `secret`, has `is-owner` on the notes' `find` and holds
     * neither `read-drafts` nor `publish`.
     */
    let a: { token: string; documentId: string };
    let b: { token: string; documentId: string };
    let noteB: { documentId: string };
    let readsDrafts: string;
    let readOnly: string;
    let fullAccess: string;

    beforeAll(async () => {
      await reset();
      await grant(
        owned(`${NOTE_UID}.find`, NOTE_UID, 'owner', { fields: ['title', 'body', 'owner'] }),
        unconditioned(`${ARTICLE_UID}.find`, ARTICLE_UID)
      );

      a = await createSignedInUser('api-tokens-a@example.com');
      b = await createSignedInUser('api-tokens-b@example.com');

      await data.documents(NOTE_UID).create({
        data: {
          title: 'note of a',
          body: 'text',
          secret: 'hidden a',
          owner: { connect: [{ documentId: a.documentId }] },
        },
      });
      noteB = await data.documents(NOTE_UID).create({
        data: {
          title: 'note of b',
          body: 'text',
          secret: 'hidden b',
          owner: { connect: [{ documentId: b.documentId }] },
        },
      });

      await data.documents(ARTICLE_UID).create({
        status: 'published',
        data: { title: 'published article', internalNotes: 'private notes' },
      });
      await data.documents(ARTICLE_UID).create({
        status: 'draft',
        data: { title: 'draft article', internalNotes: 'private notes' },
      });

      // Seeded with the app, in this order: a custom token that holds `find` on articles, a
      // read-only one and a full-access one
      [readsDrafts, readOnly, fullAccess] = ctx.seeded.apiTokens.map(({ accessKey }) => accessKey);
    });

    it('lets a custom token with find read drafts with ?status=draft, and shows every field and every entry to a read-only token', async () => {
      const drafts = await as(readsDrafts).get('/articles?status=draft');

      expect(drafts.statusCode).toBe(200);
      // Every document has a draft, a published one too: the list is the drafts of all of them
      expect(
        drafts.body.data.every(({ publishedAt }: { publishedAt: unknown }) => publishedAt === null)
      ).toBe(true);
      expect(drafts.body.data.map(({ title }: { title: string }) => title)).toEqual(
        expect.arrayContaining(['draft article', 'published article'])
      );
      expect(
        drafts.body.data.find(({ title }: { title: string }) => title === 'draft article')
          .internalNotes
      ).toBe('private notes');

      const notes = await as(readOnly).get('/notes');

      expect(notes.statusCode).toBe(200);
      expect(notes.body.data.map(({ title }: { title: string }) => title).sort()).toEqual([
        'note of a',
        'note of b',
      ]);
      expect(
        notes.body.data.every(({ secret }: { secret: unknown }) => typeof secret === 'string')
      ).toBe(true);
    });

    it('publishes on create with a full-access token, stamps no owner on a note it creates and does not hold it to is-owner', async () => {
      const article = await as(fullAccess).post('/articles', {
        body: { data: { title: 'by token' } },
      });

      expect(article.statusCode).toBe(201);
      expect(article.body.data.publishedAt).not.toBeNull();

      const created = await as(fullAccess).post('/notes', {
        body: { data: { title: 'by token' } },
      });

      expect(created.statusCode).toBe(201);

      const stored = await data
        .documents(NOTE_UID)
        .findOne({ documentId: created.body.data.documentId, populate: ['owner'] });

      expect(stored.owner).toBeNull();

      // It updates any note, B's too
      const updated = await as(fullAccess).put(`/notes/${noteB.documentId}`, {
        body: { data: { title: 'changed by token' } },
      });

      expect(updated.statusCode).toBe(200);
      expect(updated.body.data.title).toBe('changed by token');
    });

    it('never sets the explain header for a token, though an end user gets it', async () => {
      for (const token of [readOnly, fullAccess, readsDrafts]) {
        const res = await as(token).get('/articles?explain=true');

        expect(res.statusCode).toBe(200);
        expect(res.headers[HEADER]).toBeUndefined();
        expect(res.body.meta.permissions).toBeUndefined();
      }

      // The same request from an end user is explained: the configuration is on
      const user = await rq.get('/api/articles', { headers: bearer(a.token) });

      expect(user.headers[HEADER]).toBeDefined();
    });
  });
});
