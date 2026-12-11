/**
 * What the Content API does for an end user, over REST, when a write is checked against the entry
 * it would change: someone else's entry is a 404, as one that is not there (a PUT or a DELETE),
 * for a collection type, a draft & publish type (the draft decides an update, both versions a
 * delete), a localized type (every locale a request names, and every entry of the document when a
 * locale is added), profiles and users, and a single type. The strategy is in
 * `permissions-strategy`, the other writes in the rest of the `permissions-*` files.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { bearer, PROFILE_UID, USER_UID } from '../utils/constants';
import {
  BOARD_UID,
  FRENCH,
  GERMAN,
  permissionsKit,
  POST_UID,
  setupPermissionsApp,
} from '../utils/content-api-permissions';
import { ARTICLE_UID, NOTE_UID } from '../utils/fixtures';
import { IS_SELF, owned, row } from '../utils/permissions';

/** What `ctx.notFound()` sends, and what a document that doesn't exist gets */
const NOT_FOUND = {
  data: null,
  error: { status: 404, name: 'NotFoundError', message: 'Not Found', details: {} },
};

let ctx: TestApp;

const { rq, data, reset, grant, createSignedInUser } = permissionsKit(() => ctx.server);

describe('end-users: the Content API rules, over REST', () => {
  beforeAll(async () => {
    ctx = await setupPermissionsApp({ name: 'permissions-stored-entry' });
  });

  afterAll(stopAllServers);

  describe('writes checked against the stored entry', () => {
    /**
     * Authenticated in this describe: update and delete of the caller's own notes, articles, posts
     * and board, and update of their own user.
     */
    const GRANTS = [
      owned(`${NOTE_UID}.update`, NOTE_UID, 'owner'),
      owned(`${NOTE_UID}.delete`, NOTE_UID, 'owner'),
      owned(`${ARTICLE_UID}.update`, ARTICLE_UID, 'author'),
      owned(`${ARTICLE_UID}.delete`, ARTICLE_UID, 'author'),
      // A create row says who owns what a translation adds: the stamp sets the owner of the version a
      // PUT creates, which the check of that version then finds to be the caller's
      owned(`${POST_UID}.create`, POST_UID, 'owner'),
      owned(`${POST_UID}.update`, POST_UID, 'owner'),
      owned(`${POST_UID}.delete`, POST_UID, 'owner'),
      owned(`${BOARD_UID}.update`, BOARD_UID, 'owner'),
      owned(`${BOARD_UID}.delete`, BOARD_UID, 'owner'),
      row(`${USER_UID}.update`, USER_UID, {}, [{ name: IS_SELF }]),
    ];

    let a: { token: string; documentId: string };
    let b: { token: string; documentId: string };

    const createNote = async (title: string, owner: string) =>
      (
        await data.documents(NOTE_UID).create({
          data: { title, owner: { connect: [{ documentId: owner }] } },
        })
      ).documentId as string;

    const noteTitle = async (documentId: string) =>
      (await data.documents(NOTE_UID).findOne({ documentId }))?.title;

    const profileOf = async (userDocumentId: string) => {
      const profile = await data
        .documents(PROFILE_UID)
        .findFirst({ filters: { user: { documentId: userDocumentId } } });

      if (!profile) {
        throw new Error(`no profile for ${userDocumentId}: every user is made with one`);
      }

      return profile;
    };

    /** The board, if there is one: a single type has at most one document */
    const storedBoard = () => data.db.query(BOARD_UID).findOne({ populate: { owner: true } });

    const setBoard = async (title: string, owner: string) => {
      await data.db.query(BOARD_UID).deleteMany({ where: {} });
      await data.documents(BOARD_UID).create({
        data: { title, owner: { connect: [{ documentId: owner }] } },
      });
    };

    /**
     * A post document with one entry per locale, each owned by the user given for it. The first
     * entry creates the document, the others join it.
     */
    const createPost = async (title: string, owners: Record<string, string>) => {
      let documentId: string | undefined;

      for (const [locale, owner] of Object.entries(owners)) {
        const entry = await data.documents(POST_UID).create({
          locale,
          data: {
            ...(documentId === undefined ? {} : { documentId }),
            title: `${title} (${locale})`,
            owner: { connect: [{ documentId: owner }] },
          },
        });

        documentId = entry.documentId as string;
      }

      return documentId as string;
    };

    /** The locales the post has an entry in */
    const localesOf = async (documentId: string) =>
      (await data.db.query(POST_UID).findMany({ where: { documentId } }))
        .map((entry) => entry.locale as string)
        .sort();

    /** What is stored for an article: its draft and published version, with their authors */
    const versionsOfArticle = async (documentId: string) =>
      (await data.db.query(ARTICLE_UID).findMany({ where: { documentId }, populate: ['author'] }))
        .map((entry) => ({
          published: entry.publishedAt !== null,
          author: entry.author?.documentId as string | undefined,
        }))
        .sort((x, y) => Number(x.published) - Number(y.published));

    beforeAll(async () => {
      await reset();
      await grant(...GRANTS);

      a = await createSignedInUser('writes-a@example.com');
      b = await createSignedInUser('writes-b@example.com');
    });

    describe('a collection type', () => {
      it("answers 404 to PUT and DELETE on someone else's note, as it does for a note that is not there, and leaves it unchanged", async () => {
        const noteOfB = await createNote('note of b', b.documentId);

        const put = await rq.put(`/api/notes/${noteOfB}`, {
          headers: bearer(a.token),
          body: { data: { title: 'pwned' } },
        });

        expect(put.statusCode).toBe(404);
        // What `ctx.notFound()` sends, and what a document that doesn't exist gets: the two can't be
        // told apart
        expect(put.body).toEqual(NOT_FOUND);
        expect(await noteTitle(noteOfB)).toBe('note of b');

        const missingPut = await rq.put('/api/notes/no-such-document', {
          headers: bearer(a.token),
          body: { data: { title: 'pwned' } },
        });

        expect(missingPut.statusCode).toBe(404);
        expect(missingPut.body).toEqual(put.body);

        // A DELETE is a 404 too, not a silent 204
        const del = await rq.delete(`/api/notes/${noteOfB}`, { headers: bearer(a.token) });

        expect(del.statusCode).toBe(404);
        expect(del.body).toEqual(NOT_FOUND);
        expect(await noteTitle(noteOfB)).toBe('note of b');

        const missingDel = await rq.delete('/api/notes/no-such-document', {
          headers: bearer(a.token),
        });

        expect(missingDel.statusCode).toBe(404);
        expect(missingDel.body).toEqual(del.body);
      });

      it("updates and deletes the caller's own note", async () => {
        const noteOfA = await createNote('note of a', a.documentId);

        const put = await rq.put(`/api/notes/${noteOfA}`, {
          headers: bearer(a.token),
          body: { data: { title: 'renamed' } },
        });

        expect(put.statusCode).toBe(200);
        expect(await noteTitle(noteOfA)).toBe('renamed');

        const del = await rq.delete(`/api/notes/${noteOfA}`, { headers: bearer(a.token) });

        expect(del.statusCode).toBe(204);
        expect(await data.documents(NOTE_UID).findOne({ documentId: noteOfA })).toBeNull();
      });

      it("checks the draft of a draft & publish type: 404 on someone else's article", async () => {
        const create = (title: string, author: string) =>
          data.documents(ARTICLE_UID).create({
            data: { title, author: { connect: [{ documentId: author }] } },
          });
        const draftTitle = async (documentId: string) =>
          (await data.documents(ARTICLE_UID).findOne({ documentId, status: 'draft' }))?.title;

        const ofB = await create('article of b', b.documentId);
        const ofA = await create('article of a', a.documentId);

        const other = await rq.put(`/api/articles/${ofB.documentId}`, {
          headers: bearer(a.token),
          body: { data: { title: 'pwned' } },
        });

        expect(other.statusCode).toBe(404);
        expect(await draftTitle(ofB.documentId)).toBe('article of b');

        const own = await rq.put(`/api/articles/${ofA.documentId}`, {
          headers: bearer(a.token),
          body: { data: { title: 'edited' } },
        });

        expect(own.statusCode).toBe(200);
        expect(await draftTitle(ofA.documentId)).toBe('edited');
      });

      it("refuses a DELETE that would remove a published version that isn't the caller's, with the draft theirs", async () => {
        const { documentId } = await data.documents(ARTICLE_UID).create({
          status: 'published',
          data: { title: 'article', author: { connect: [{ documentId: b.documentId }] } },
        });

        // The draft is handed to A, the published version keeps naming B
        await data.documents(ARTICLE_UID).update({
          documentId,
          data: { author: { set: [{ documentId: a.documentId }] } },
        });

        expect(await versionsOfArticle(documentId)).toEqual([
          { published: false, author: a.documentId },
          { published: true, author: b.documentId },
        ]);

        const refused = await rq.delete(`/api/articles/${documentId}`, {
          headers: bearer(a.token),
        });

        expect(refused.statusCode).toBe(404);
        expect(refused.body).toEqual(NOT_FOUND);
        expect(await versionsOfArticle(documentId)).toHaveLength(2);

        // An update writes the draft, so the draft is what decides it. A holds no `publish` row, so
        // the PUT writes the draft and nothing more: B's published version, which a publish would
        // replace, is left as it was (the publish gate has it with publish rows too)
        const put = await rq.put(`/api/articles/${documentId}`, {
          headers: bearer(a.token),
          body: { data: { title: 'taken over' } },
        });

        expect(put.statusCode).toBe(200);
        expect(put.body.data.publishedAt).toBeNull();
        expect(await versionsOfArticle(documentId)).toEqual([
          { published: false, author: a.documentId },
          { published: true, author: b.documentId },
        ]);
        expect(
          (await data.documents(ARTICLE_UID).findOne({ documentId, status: 'published' })).title
        ).toBe('article');

        // Both versions are A's once the draft is published: the DELETE removes them
        await data.documents(ARTICLE_UID).publish({ documentId });

        expect(await versionsOfArticle(documentId)).toEqual([
          { published: false, author: a.documentId },
          { published: true, author: a.documentId },
        ]);

        const own = await rq.delete(`/api/articles/${documentId}`, { headers: bearer(a.token) });

        expect(own.statusCode).toBe(204);
        expect(await versionsOfArticle(documentId)).toEqual([]);
      });
    });

    describe('a localized collection type', () => {
      it("refuses a DELETE of every locale, or of a list of them, when one isn't the caller's, and deletes the locales in scope of the caller's own post, and only those", async () => {
        const post = await createPost('post', { en: a.documentId, [FRENCH]: b.documentId });

        for (const locale of ['*', ['en', FRENCH]]) {
          const res = await rq.delete(`/api/posts/${post}`, {
            headers: bearer(a.token),
            qs: { locale },
          });

          expect(res.statusCode).toBe(404);
          expect(res.body).toEqual(NOT_FOUND);
        }

        expect(await localesOf(post)).toEqual(['en', FRENCH]);

        const own = await createPost('own', { en: a.documentId, [FRENCH]: a.documentId });
        const star = await rq.delete(`/api/posts/${own}`, {
          headers: bearer(a.token),
          qs: { locale: '*' },
        });

        expect(star.statusCode).toBe(204);
        expect(await localesOf(own)).toEqual([]);

        const listed = await createPost('listed', { en: a.documentId, [FRENCH]: a.documentId });
        const list = await rq.delete(`/api/posts/${listed}`, {
          headers: bearer(a.token),
          qs: { locale: ['en', FRENCH] },
        });

        expect(list.statusCode).toBe(204);
        expect(await localesOf(listed)).toEqual([]);

        // Without a locale the write is the default locale's alone, and so is the check: the French
        // entry is B's and stays, the English one is A's and goes
        const mixed = await createPost('mixed', { en: a.documentId, [FRENCH]: b.documentId });
        const single = await rq.delete(`/api/posts/${mixed}`, { headers: bearer(a.token) });

        expect(single.statusCode).toBe(204);
        expect(await localesOf(mixed)).toEqual([FRENCH]);
      });

      it("answers 404 to a PUT that adds a locale to someone else's post, or unless every entry of the document is the caller's, and adds it to the caller's own", async () => {
        const postOfB = await createPost('b', { en: b.documentId });
        const postOfA = await createPost('a', { en: a.documentId });

        const refused = await rq.put(`/api/posts/${postOfB}`, {
          headers: bearer(a.token),
          qs: { locale: FRENCH },
          body: { data: { title: 'pwned' } },
        });

        expect(refused.statusCode).toBe(404);
        expect(refused.body).toEqual(NOT_FOUND);
        expect(await localesOf(postOfB)).toEqual(['en']);

        const added = await rq.put(`/api/posts/${postOfA}`, {
          headers: bearer(a.token),
          qs: { locale: FRENCH },
          body: { data: { title: 'en français' } },
        });

        expect(added.statusCode).toBe(200);
        expect(await localesOf(postOfA)).toEqual(['en', FRENCH]);

        // The locale the document has is not a way in: A's English entry does not make B's French one
        // A's to write
        const postWithFrenchOfB = await createPost('mixed', {
          en: a.documentId,
          [FRENCH]: b.documentId,
        });
        const other = await rq.put(`/api/posts/${postWithFrenchOfB}`, {
          headers: bearer(a.token),
          qs: { locale: FRENCH },
          body: { data: { title: 'pwned' } },
        });

        expect(other.statusCode).toBe(404);

        // One entry is A's and another is B's, either way round: adding a locale copies from the
        // document, which is not all A's to write
        for (const post of [
          postWithFrenchOfB,
          await createPost('mixed the other way', { en: b.documentId, [FRENCH]: a.documentId }),
        ]) {
          const notAll = await rq.put(`/api/posts/${post}`, {
            headers: bearer(a.token),
            qs: { locale: GERMAN },
            body: { data: { title: 'pwned' } },
          });

          expect(notAll.statusCode).toBe(404);
          expect(notAll.body).toEqual(NOT_FOUND);

          expect(await localesOf(post)).toEqual(['en', FRENCH]);
        }

        const own = await createPost('own', { en: a.documentId, [FRENCH]: a.documentId });
        const addedGerman = await rq.put(`/api/posts/${own}`, {
          headers: bearer(a.token),
          qs: { locale: GERMAN },
          body: { data: { title: 'auf Deutsch' } },
        });

        expect(addedGerman.statusCode).toBe(200);
        expect(await localesOf(own)).toEqual(['de', 'en', FRENCH]);
      });
    });

    it("answers 404 to PUT /api/profiles/:id on someone else's profile and to PUT /api/users/:id on someone else's user", async () => {
      const profileOfB = await profileOf(b.documentId);
      const profileOfA = await profileOf(a.documentId);

      const other = await rq.put(`/api/profiles/${profileOfB.documentId}`, {
        headers: bearer(a.token),
        body: { data: {} },
      });

      expect(other.statusCode).toBe(404);
      expect((await profileOf(b.documentId)).updatedAt).toEqual(profileOfB.updatedAt);

      const own = await rq.put(`/api/profiles/${profileOfA.documentId}`, {
        headers: bearer(a.token),
        body: { data: {} },
      });

      expect(own.statusCode).toBe(200);

      const before = await data.documents(USER_UID).findOne({ documentId: b.documentId });
      const user = await rq.put(`/api/users/${b.documentId}`, {
        headers: bearer(a.token),
        body: { data: { name: 'pwned' } },
      });

      expect(user.statusCode).toBe(404);
      expect((await data.documents(USER_UID).findOne({ documentId: b.documentId })).name).toBe(
        before.name
      );
    });

    it('answers 400 to DELETE /api/profiles/:id from a role granted delete, and keeps the profile: a profile is deleted with its user', async () => {
      await grant(owned(`${PROFILE_UID}.delete`, PROFILE_UID, 'user'), ...GRANTS);

      try {
        const profile = await profileOf(a.documentId);

        const res = await rq.delete(`/api/profiles/${profile.documentId}`, {
          headers: bearer(a.token),
        });

        expect(res.statusCode).toBe(400);
        expect(res.body.error.message).toBe('A profile is created and deleted with its user');
        expect((await profileOf(a.documentId)).documentId).toBe(profile.documentId);
      } finally {
        await grant(...GRANTS);
      }
    });

    describe('a single type', () => {
      it("checks a single type's update and delete against its existing document", async () => {
        await setBoard('board of b', b.documentId);

        const put = await rq.put('/api/board', {
          headers: bearer(a.token),
          body: { data: { title: 'pwned' } },
        });
        const del = await rq.delete('/api/board', { headers: bearer(a.token) });

        expect(put.statusCode).toBe(404);
        expect(del.statusCode).toBe(404);
        expect(await storedBoard()).toMatchObject({
          title: 'board of b',
          owner: { documentId: b.documentId },
        });

        await setBoard('board of a', a.documentId);

        const ownPut = await rq.put('/api/board', {
          headers: bearer(a.token),
          body: { data: { title: 'renamed' } },
        });

        expect(ownPut.statusCode).toBe(200);
        expect((await storedBoard()).title).toBe('renamed');

        const ownDel = await rq.delete('/api/board', { headers: bearer(a.token) });

        expect(ownDel.statusCode).toBe(204);
        expect(await storedBoard()).toBeNull();
      });

      it('answers a DELETE with no document as it answers a refused one: 404, not a 204 that gives it away', async () => {
        await setBoard('board of b', b.documentId);

        const refused = await rq.delete('/api/board', { headers: bearer(a.token) });

        await data.db.query(BOARD_UID).deleteMany({ where: {} });

        const none = await rq.delete('/api/board', { headers: bearer(a.token) });

        expect(refused.statusCode).toBe(404);
        expect(refused.body).toEqual(NOT_FOUND);
        expect(none.statusCode).toBe(404);
        expect(none.body).toEqual(refused.body);
      });

      it('holds the document the first update creates to the update rows, once written', async () => {
        await data.db.query(BOARD_UID).deleteMany({ where: {} });

        // No create row: nothing stamps the owner, so the new document is no one's and is-owner
        // refuses it. The write is rolled back
        const unowned = await rq.put('/api/board', {
          headers: bearer(a.token),
          body: { data: { title: 'first' } },
        });

        expect(unowned.statusCode).toBe(404);
        expect(unowned.body).toEqual(NOT_FOUND);
        expect(await storedBoard()).toBeNull();

        // A create row stamps the creator as owner: the first PUT is theirs
        await grant(...GRANTS, owned(`${BOARD_UID}.create`, BOARD_UID, 'owner'));

        try {
          const res = await rq.put('/api/board', {
            headers: bearer(a.token),
            body: { data: { title: 'first' } },
          });

          expect(res.statusCode).toBe(200);
          expect((await storedBoard()).title).toBe('first');
          expect((await storedBoard()).owner.documentId).toBe(a.documentId);
        } finally {
          await grant(...GRANTS);
        }
      });
    });
  });
});
