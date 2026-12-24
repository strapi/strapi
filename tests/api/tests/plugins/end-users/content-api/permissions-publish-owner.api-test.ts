/**
 * What the Content API does for an end user, over REST, on writes: the publish gate (a create or an
 * update publishes only with a `publish` row, and never over a published version the caller does
 * not own), the owner (stamped on create, never sent in a body, set on the locale an update adds),
 * and the fields only the plugin writes. The strategy is in `permissions-strategy`, the reads in
 * `permissions-reads`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { bearer, PROFILE_UID, USER_UID } from '../utils/constants';
import {
  BANNER_UID,
  FRENCH,
  permissionsKit,
  POST_UID,
  setupPermissionsApp,
} from '../utils/content-api-permissions';
import { emptyTables, resetRoles, setRolePermissions } from '../utils/end-users-fixtures';
import { ARTICLE_UID, NOTE_UID, TAG_UID } from '../utils/fixtures';
import { owned, unconditioned } from '../utils/permissions';

/** What `ctx.notFound()` sends, and what a document that doesn't exist gets */
const NOT_FOUND = {
  data: null,
  error: { status: 404, name: 'NotFoundError', message: 'Not Found', details: {} },
};

let ctx: TestApp;

const { rq, data, reset, grant, createSignedInUser } = permissionsKit(() => ctx.server);

describe('end-users: the Content API rules, over REST', () => {
  beforeAll(async () => {
    ctx = await setupPermissionsApp({ name: 'permissions-publish-owner' });
  });

  afterAll(stopAllServers);

  describe('the publish gate, the owner and the locked fields of writes', () => {
    let a: { token: string; documentId: string };
    let b: { token: string; documentId: string };

    const ARTICLE_WRITES = [
      owned(`${ARTICLE_UID}.create`, ARTICLE_UID, 'author'),
      owned(`${ARTICLE_UID}.update`, ARTICLE_UID, 'author'),
    ];

    /** What is stored for a document: each version, draft first, with its title and owner */
    const versionsOf = async (uid: string, documentId: string, ownerField: string) =>
      (await data.db.query(uid).findMany({ where: { documentId }, populate: [ownerField] }))
        .map((entry) => ({
          published: entry.publishedAt !== null,
          title: entry.title as string,
          owner: entry[ownerField]?.documentId as string | undefined,
        }))
        .sort((x, y) => Number(x.published) - Number(y.published));

    const articlesCount = (status: 'draft' | 'published') =>
      data.documents(ARTICLE_UID).count({ status });

    const createArticle = (
      title: string,
      author: string,
      status: 'draft' | 'published' = 'draft'
    ) =>
      data.documents(ARTICLE_UID).create({
        status,
        data: { title, author: { connect: [{ documentId: author }] } },
      });

    beforeAll(async () => {
      await reset();

      a = await createSignedInUser('publish-a@example.com');
      b = await createSignedInUser('publish-b@example.com');
    });

    beforeEach(async () => {
      await emptyTables(ctx.server, [ARTICLE_UID, BANNER_UID, POST_UID]);
    });

    describe('the publish gate', () => {
      it('creates a draft without publish when no status is asked, and refuses ?status=published with a 403 before anything is written', async () => {
        await grant(...ARTICLE_WRITES);

        const publishedBefore = await articlesCount('published');
        const draftsBefore = await articlesCount('draft');

        const asked = await rq.post('/api/articles?status=published', {
          headers: bearer(a.token),
          body: { data: { title: 'd' } },
        });

        expect(asked.statusCode).toBe(403);
        expect(asked.body.error.name).toBe('ForbiddenError');
        expect(await articlesCount('published')).toBe(publishedBefore);
        expect(await articlesCount('draft')).toBe(draftsBefore);

        // The REST default is published, which publish gates: no status asked is a draft
        const bare = await rq.post('/api/articles', {
          headers: bearer(a.token),
          body: { data: { title: 'bare' } },
        });

        expect(bare.statusCode).toBe(201);
        expect(bare.body.data.publishedAt).toBeNull();
        expect(await articlesCount('published')).toBe(publishedBefore);
        expect(await versionsOf(ARTICLE_UID, bare.body.data.documentId, 'author')).toEqual([
          { published: false, title: 'bare', owner: a.documentId },
        ]);
      });

      it("publishes on create with publish, and the caller's new entry under publish with is-owner", async () => {
        await grant(
          unconditioned(`${ARTICLE_UID}.create`, ARTICLE_UID),
          unconditioned(`${ARTICLE_UID}.publish`, ARTICLE_UID)
        );

        const publishedBefore = await articlesCount('published');

        const res = await rq.post('/api/articles', {
          headers: bearer(a.token),
          body: { data: { title: 'live' } },
        });

        expect(res.statusCode).toBe(201);
        expect(res.body.data.publishedAt).not.toBeNull();
        expect(await articlesCount('published')).toBe(publishedBefore + 1);

        // A draft can still be asked for
        const draft = await rq.post('/api/articles?status=draft', {
          headers: bearer(a.token),
          body: { data: { title: 'wip' } },
        });

        expect(draft.statusCode).toBe(201);
        expect(draft.body.data.publishedAt).toBeNull();

        await grant(...ARTICLE_WRITES, owned(`${ARTICLE_UID}.publish`, ARTICLE_UID, 'author'));

        const mine = await rq.post('/api/articles', {
          headers: bearer(a.token),
          body: { data: { title: 'mine' } },
        });

        expect(mine.statusCode).toBe(201);
        // The published version answers
        expect(mine.body.data.publishedAt).not.toBeNull();
        expect(await versionsOf(ARTICLE_UID, mine.body.data.documentId, 'author')).toEqual([
          { published: false, title: 'mine', owner: a.documentId },
          { published: true, title: 'mine', owner: a.documentId },
        ]);
      });

      it("updates only the draft without publish, and publishes an update of the caller's own article under publish with is-owner", async () => {
        await grant(...ARTICLE_WRITES);

        const { documentId } = await createArticle('published', a.documentId, 'published');

        const res = await rq.put(`/api/articles/${documentId}`, {
          headers: bearer(a.token),
          body: { data: { title: 'edited' } },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body.data.publishedAt).toBeNull();
        expect(await versionsOf(ARTICLE_UID, documentId, 'author')).toEqual([
          { published: false, title: 'edited', owner: a.documentId },
          { published: true, title: 'published', owner: a.documentId },
        ]);

        // Asking for it is refused, and nothing is written
        const asked = await rq.put(`/api/articles/${documentId}?status=published`, {
          headers: bearer(a.token),
          body: { data: { title: 'edited again' } },
        });

        expect(asked.statusCode).toBe(403);
        expect(await versionsOf(ARTICLE_UID, documentId, 'author')).toEqual([
          { published: false, title: 'edited', owner: a.documentId },
          { published: true, title: 'published', owner: a.documentId },
        ]);

        await grant(...ARTICLE_WRITES, owned(`${ARTICLE_UID}.publish`, ARTICLE_UID, 'author'));

        const published = await rq.put(`/api/articles/${documentId}`, {
          headers: bearer(a.token),
          body: { data: { title: 'edited and published' } },
        });

        expect(published.statusCode).toBe(200);
        expect(published.body.data.publishedAt).not.toBeNull();
        expect(await versionsOf(ARTICLE_UID, documentId, 'author')).toEqual([
          { published: false, title: 'edited and published', owner: a.documentId },
          { published: true, title: 'edited and published', owner: a.documentId },
        ]);
      });

      it("does not publish over a published version that is not the caller's: the draft alone is written", async () => {
        const { documentId } = await createArticle('published', b.documentId, 'published');

        // The draft is handed to A, the published version keeps naming B
        await data.documents(ARTICLE_UID).update({
          documentId,
          data: { author: { set: [{ documentId: a.documentId }] } },
        });

        for (const rows of [
          // No publish row: a draft, whoever the published version names
          ARTICLE_WRITES,
          // A conditioned one: the publish replaces B's version, which is not A's
          [...ARTICLE_WRITES, owned(`${ARTICLE_UID}.publish`, ARTICLE_UID, 'author')],
        ]) {
          await grant(...rows);

          const res = await rq.put(`/api/articles/${documentId}`, {
            headers: bearer(a.token),
            body: { data: { title: 'taken over' } },
          });

          expect(res.statusCode).toBe(200);
          expect(res.body.data.publishedAt).toBeNull();

          expect(await versionsOf(ARTICLE_UID, documentId, 'author')).toEqual([
            { published: false, title: 'taken over', owner: a.documentId },
            { published: true, title: 'published', owner: b.documentId },
          ]);
        }

        // Someone else's draft is a 404 whatever the publish says
        const ofB = await createArticle('b', b.documentId);
        const refused = await rq.put(`/api/articles/${ofB.documentId}`, {
          headers: bearer(a.token),
          body: { data: { title: 'pwned' } },
        });

        expect(refused.statusCode).toBe(404);
        expect(refused.body).toEqual(NOT_FOUND);
      });

      it('writes a draft first, so the drafts gate sees it: related drafts are not populated unchecked', async () => {
        await grant(...ARTICLE_WRITES, unconditioned(`${TAG_UID}.find`, TAG_UID));

        const refused = await rq.post('/api/articles?populate=tags', {
          headers: bearer(a.token),
          body: { data: { title: 'with tags' } },
        });

        expect(refused.statusCode).toBe(403);
        expect(refused.body.error.details).toMatchObject({
          code: 'DRAFT_READ_FORBIDDEN',
          uid: TAG_UID,
        });
        expect(await articlesCount('draft')).toBe(0);

        // With publish the write is published, and the tags it shows are the published ones
        await grant(
          ...ARTICLE_WRITES,
          unconditioned(`${ARTICLE_UID}.publish`, ARTICLE_UID),
          unconditioned(`${TAG_UID}.find`, TAG_UID)
        );

        const allowed = await rq.post('/api/articles?populate=tags', {
          headers: bearer(a.token),
          body: { data: { title: 'with tags' } },
        });

        expect(allowed.statusCode).toBe(201);
      });

      describe('a single type', () => {
        const BANNER_WRITES = [
          owned(`${BANNER_UID}.create`, BANNER_UID, 'owner'),
          owned(`${BANNER_UID}.update`, BANNER_UID, 'owner'),
        ];

        const putBanner = (token: string, title: string, qs = '') =>
          rq.put(`/api/banner${qs}`, { headers: bearer(token), body: { data: { title } } });

        const bannerVersions = async () =>
          (await data.db.query(BANNER_UID).findMany({ populate: ['owner'] }))
            .map((entry) => ({
              published: entry.publishedAt !== null,
              title: entry.title as string,
              owner: entry.owner?.documentId as string | undefined,
            }))
            .sort((x, y) => Number(x.published) - Number(y.published));

        it('sets the owner on the update that creates the document, and publishes only with publish', async () => {
          await grant(...BANNER_WRITES);

          // Published is asked for without the permission: refused, and no document is created
          const asked = await putBanner(a.token, 'first', '?status=published');

          expect(asked.statusCode).toBe(403);
          expect(await bannerVersions()).toEqual([]);

          const first = await putBanner(a.token, 'first');

          expect(first.statusCode).toBe(200);
          expect(first.body.data.publishedAt).toBeNull();
          expect(await bannerVersions()).toEqual([
            { published: false, title: 'first', owner: a.documentId },
          ]);

          // The creator can update it next time, and nobody else can
          expect((await putBanner(a.token, 'second')).statusCode).toBe(200);
          expect((await putBanner(b.token, 'pwned')).statusCode).toBe(404);
          expect((await bannerVersions())[0].title).toBe('second');
        });

        it("publishes the first document with a conditioned publish, because it is the caller's", async () => {
          await grant(...BANNER_WRITES, owned(`${BANNER_UID}.publish`, BANNER_UID, 'owner'));

          const first = await putBanner(a.token, 'first');

          expect(first.statusCode).toBe(200);
          expect(first.body.data.publishedAt).not.toBeNull();
          expect(await bannerVersions()).toEqual([
            { published: false, title: 'first', owner: a.documentId },
            { published: true, title: 'first', owner: a.documentId },
          ]);
        });

        it("does not publish over a published version that is not the caller's", async () => {
          await grant(...BANNER_WRITES, owned(`${BANNER_UID}.publish`, BANNER_UID, 'owner'));

          const { documentId } = await data.documents(BANNER_UID).create({
            status: 'published',
            data: { title: 'published', owner: { connect: [{ documentId: b.documentId }] } },
          });

          await data.documents(BANNER_UID).update({
            documentId,
            data: { owner: { set: [{ documentId: a.documentId }] } },
          });

          const res = await putBanner(a.token, 'taken over');

          expect(res.statusCode).toBe(200);
          expect(res.body.data.publishedAt).toBeNull();
          expect(await bannerVersions()).toEqual([
            { published: false, title: 'taken over', owner: a.documentId },
            { published: true, title: 'published', owner: b.documentId },
          ]);
        });
      });
    });

    describe('the owner', () => {
      it('sets the owner to the caller on create, and answers 400 naming author when a create body sends one', async () => {
        await grant(...ARTICLE_WRITES);

        const res = await rq.post('/api/articles', {
          headers: bearer(a.token),
          body: { data: { title: 'mine' } },
        });

        expect(res.statusCode).toBe(201);
        expect(await versionsOf(ARTICLE_UID, res.body.data.documentId, 'author')).toEqual([
          { published: false, title: 'mine', owner: a.documentId },
        ]);

        for (const author of [
          { connect: [{ documentId: b.documentId }] },
          { set: [{ documentId: a.documentId }] },
          null,
        ]) {
          const sneaky = await rq.post('/api/articles', {
            headers: bearer(a.token),
            body: { data: { title: 'sneaky', author } },
          });

          expect(sneaky.statusCode).toBe(400);
          expect(sneaky.body.error.name).toBe('ValidationError');
          expect(sneaky.body.error.message).toContain('author');
          expect(sneaky.body.error.details).toMatchObject({ key: 'author' });
        }

        expect(await articlesCount('draft')).toBe(1);

        // The same 400 with user.find: the field is named for every role
        await grant(...ARTICLE_WRITES, unconditioned(`${USER_UID}.find`, USER_UID));

        const withFind = await rq.post('/api/articles', {
          headers: bearer(a.token),
          body: { data: { title: 'sneaky', author: { connect: [{ documentId: b.documentId }] } } },
        });

        expect(withFind.statusCode).toBe(400);
        expect(withFind.body.error.details).toMatchObject({ key: 'author' });
      });

      it("answers 400 naming author when an update changes the owner and changes nothing, and 404, not 400, for someone else's entry", async () => {
        await grant(...ARTICLE_WRITES);

        const { documentId } = await createArticle('mine', a.documentId);

        for (const author of [{ set: [{ documentId: b.documentId }] }, { disconnect: [] }, null]) {
          const res = await rq.put(`/api/articles/${documentId}`, {
            headers: bearer(a.token),
            body: { data: { title: 'handed over', author } },
          });

          expect(res.statusCode).toBe(400);
          expect(res.body.error.name).toBe('ValidationError');
          expect(res.body.error.details).toMatchObject({ key: 'author' });
        }

        expect(await versionsOf(ARTICLE_UID, documentId, 'author')).toEqual([
          { published: false, title: 'mine', owner: a.documentId },
        ]);

        const ofB = await createArticle('b', b.documentId);

        const other = await rq.put(`/api/articles/${ofB.documentId}`, {
          headers: bearer(a.token),
          body: { data: { author: { set: [{ documentId: a.documentId }] } } },
        });

        // The entry check comes first: a 400 would tell A the entry exists
        expect(other.statusCode).toBe(404);
        expect(other.body).toEqual(NOT_FOUND);
      });

      it('refuses a create to a caller the create row cannot name an owner for: Public under is-owner', async () => {
        await setRolePermissions(ctx.server, 'public', [
          owned(`${NOTE_UID}.create`, NOTE_UID, 'owner'),
        ]);

        const notes = () => data.db.query(NOTE_UID).count();
        const before = await notes();

        const res = await rq.post('/api/notes', { body: { data: { title: 'ownerless' } } });

        expect(res.statusCode).toBe(403);
        expect(await notes()).toBe(before);

        await setRolePermissions(ctx.server, 'public', []);

        // The Authenticated role with the same row is stamped and let through
        await grant(owned(`${NOTE_UID}.create`, NOTE_UID, 'owner'));

        const own = await rq.post('/api/notes', {
          headers: bearer(a.token),
          body: { data: { title: 'mine' } },
        });

        expect(own.statusCode).toBe(201);
        expect(await notes()).toBe(before + 1);
      });
    });

    describe('a localized collection type', () => {
      const createPost = async (owner: string) =>
        (
          await data.documents(POST_UID).create({
            locale: 'en',
            data: { title: 'post', owner: { connect: [{ documentId: owner }] } },
          })
        ).documentId as string;

      const ownersOf = async (documentId: string) =>
        Object.fromEntries(
          (
            await data.db.query(POST_UID).findMany({ where: { documentId }, populate: ['owner'] })
          ).map((entry) => [entry.locale, entry.owner?.documentId])
        );

      it('sets the owner on the locale an update adds', async () => {
        await grant(
          owned(`${POST_UID}.create`, POST_UID, 'owner'),
          owned(`${POST_UID}.update`, POST_UID, 'owner')
        );

        const documentId = await createPost(a.documentId);

        const res = await rq.put(`/api/posts/${documentId}`, {
          headers: bearer(a.token),
          qs: { locale: FRENCH },
          body: { data: { title: 'en français' } },
        });

        expect(res.statusCode).toBe(200);
        expect(await ownersOf(documentId)).toEqual({ en: a.documentId, [FRENCH]: a.documentId });

        // The owner is still not the body's to send
        const sneaky = await rq.put(`/api/posts/${documentId}`, {
          headers: bearer(a.token),
          qs: { locale: FRENCH },
          body: { data: { owner: { set: [{ documentId: b.documentId }] } } },
        });

        expect(sneaky.statusCode).toBe(400);
        expect(sneaky.body.error.details).toMatchObject({ key: 'owner' });
      });

      it("adds no locale whose version would not be the caller's: the write is rolled back", async () => {
        // No create row, so no owner is set on the version the update adds: it matches nobody
        await grant(owned(`${POST_UID}.update`, POST_UID, 'owner'));

        const documentId = await createPost(a.documentId);

        const res = await rq.put(`/api/posts/${documentId}`, {
          headers: bearer(a.token),
          qs: { locale: FRENCH },
          body: { data: { title: 'en français' } },
        });

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual(NOT_FOUND);
        expect(await ownersOf(documentId)).toEqual({ en: a.documentId });
      });
    });

    describe('the locked fields', () => {
      it('answers 400 naming user to PUT /api/profiles/:id that sends a user, under the default grants', async () => {
        await resetRoles(ctx.server);

        const profile = await data
          .documents(PROFILE_UID)
          .findFirst({ filters: { user: { documentId: a.documentId } } });

        const res = await rq.put(`/api/profiles/${profile.documentId}`, {
          headers: bearer(a.token),
          body: { data: { user: { set: [{ documentId: b.documentId }] } } },
        });

        expect(res.statusCode).toBe(400);
        expect(res.body.error.name).toBe('ValidationError');
        expect(res.body.error.message).toContain('user');
        expect(res.body.error.details).toMatchObject({ key: 'user' });
      });
    });
  });
});
