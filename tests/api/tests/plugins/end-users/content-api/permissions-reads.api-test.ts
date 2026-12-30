/**
 * What the Content API does for an end user, over REST: the field rules of a role (fields lists, a
 * populated relation, component sub-paths, hidden fields in filters and sorts, the populate depth
 * limit), and the drafts gate (`read-drafts`, on the type read and on every type it populates,
 * filters or sorts through), for a collection type, a single type and a relation from a type
 * without draft & publish. The strategy is in `permissions-strategy`, the writes in the rest of
 * the `permissions-*` files.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import type { TestApp } from '../../../helpers';
import { bearer } from '../utils/constants';
import {
  HOMEPAGE_UID,
  permissionsKit,
  setupPermissionsApp,
  SHELF_UID,
  TITLE_STARTS_OK,
} from '../utils/content-api-permissions';
import { setRolePermissions } from '../utils/end-users-fixtures';
import { ARTICLE_UID, FOLDER_UID, NOTE_UID, TAG_UID } from '../utils/fixtures';
import { owned, row, unconditioned } from '../utils/permissions';

/** The drafts gate's refusal, as a REST client sees it */
const draftsForbidden = (uid: string) => ({
  data: null,
  error: {
    status: 403,
    name: 'PolicyError',
    message: 'Reading drafts is not allowed',
    details: { code: 'DRAFT_READ_FORBIDDEN', uid },
  },
});

let ctx: TestApp;

const { rq, data, reset, grant, createSignedInUser } = permissionsKit(() => ctx.server);

describe('end-users: the Content API rules, over REST', () => {
  beforeAll(async () => {
    ctx = await setupPermissionsApp({ name: 'permissions-reads' });
  });

  afterAll(stopAllServers);

  describe('field rules', () => {
    const NOTE_FIND = ['title', 'body', 'owner', 'folder'];

    /** A row with the fields (and the populate depth) it lists */
    const fieldsRow = (
      action: string,
      subject: string,
      fields?: string[],
      populateDepth?: number
    ) =>
      unconditioned(action, subject, {
        ...(fields ? { fields } : {}),
        ...(populateDepth === undefined ? {} : { populateDepth }),
      });

    /**
     * Authenticated: notes list `title`, `body`, `owner` and `folder` on `find` and add `secret` on
     * `findOne`; folders list `notes` only (their `name` is hidden); articles are written with a
     * create list and a shorter update list.
     */
    const GRANTS = [
      fieldsRow(`${NOTE_UID}.find`, NOTE_UID, NOTE_FIND),
      fieldsRow(`${NOTE_UID}.findOne`, NOTE_UID, [...NOTE_FIND, 'secret']),
      fieldsRow(`${FOLDER_UID}.find`, FOLDER_UID, ['notes']),
      fieldsRow(`${ARTICLE_UID}.find`, ARTICLE_UID, ['title', 'seo.metaTitle', 'author']),
      fieldsRow(`${ARTICLE_UID}.create`, ARTICLE_UID, ['title', 'body', 'seo.metaTitle']),
      fieldsRow(`${ARTICLE_UID}.update`, ARTICLE_UID, ['body']),
    ];

    let a: { token: string; documentId: string };
    let note: { documentId: string };
    let folder: { documentId: string };

    const get = (url: string) => rq.get(url, { headers: bearer(a.token) });

    beforeAll(async () => {
      await reset();
      await grant(...GRANTS);

      a = await createSignedInUser('field-rules-a@example.com');

      folder = await data.documents(FOLDER_UID).create({ data: { name: 'Inbox' } });
      note = await data.documents(NOTE_UID).create({
        data: {
          title: 'first',
          body: 'text',
          secret: 'hidden',
          owner: { connect: [{ documentId: a.documentId }] },
          folder: { connect: [{ documentId: folder.documentId }] },
        },
      });

      // Published, so the draft & publish type is readable without read-drafts
      await data.documents(ARTICLE_UID).create({
        status: 'published',
        data: {
          title: 'article',
          body: 'text',
          internalNotes: 'private',
          seo: { metaTitle: 'meta title', metaDescription: 'meta description' },
        },
      });
    });

    it('strips a field missing from the find list, uses the findOne fields on GET /:id, and keeps an allowed component sub-path', async () => {
      const list = await get('/api/notes');

      expect(list.statusCode).toBe(200);
      expect(list.body.data.length).toBeGreaterThan(0);
      expect(
        list.body.data.every((n: Record<string, unknown>) => !('secret' in n) && 'title' in n)
      ).toBe(true);

      const one = await get(`/api/notes/${note.documentId}`);

      expect(one.statusCode).toBe(200);
      expect(one.body.data).toMatchObject({ title: 'first', secret: 'hidden' });

      const articles = await get('/api/articles?populate=seo');

      expect(articles.statusCode).toBe(200);
      expect(articles.body.data[0].seo).toMatchObject({ metaTitle: 'meta title' });
      expect(articles.body.data[0].seo).not.toHaveProperty('metaDescription');
      expect(articles.body.data[0]).not.toHaveProperty('body');
    });

    it("applies the target type's find fields to a populated relation", async () => {
      const res = await get(`/api/notes/${note.documentId}?populate=folder`);

      expect(res.statusCode).toBe(200);
      // Folders list `notes` only: the note's own list does not decide what its folder shows
      expect(res.body.data.folder.documentId).toBe(folder.documentId);
      expect(res.body.data.folder).not.toHaveProperty('name');
    });

    it('answers 400 naming the field when a create sends one outside the create list, or a component field it does not name', async () => {
      const outside = await rq.post('/api/articles', {
        headers: bearer(a.token),
        body: { data: { title: 'draft', internalNotes: 'x' } },
      });

      expect(outside.statusCode).toBe(400);
      expect(outside.body.error.message).toContain('internalNotes');
      expect(outside.body.error.details).toMatchObject({ key: 'internalNotes' });

      const component = await rq.post('/api/articles', {
        headers: bearer(a.token),
        body: { data: { title: 'draft', seo: { metaDescription: 'x' } } },
      });

      expect(component.statusCode).toBe(400);
      expect(component.body.error.message).toContain('metaDescription');
    });

    it('accepts title on create and refuses it on update, where the list names body only', async () => {
      const created = await rq.post('/api/articles', {
        headers: bearer(a.token),
        body: { data: { title: 'allowed', seo: { metaTitle: 'm' } } },
      });

      expect(created.statusCode).toBe(201);

      const refused = await rq.put(`/api/articles/${created.body.data.documentId}`, {
        headers: bearer(a.token),
        body: { data: { title: 'renamed' } },
      });

      expect(refused.statusCode).toBe(400);
      expect(refused.body.error.message).toContain('title');

      const allowed = await rq.put(`/api/articles/${created.body.data.documentId}`, {
        headers: bearer(a.token),
        body: { data: { body: 'edited' } },
      });

      expect(allowed.statusCode).toBe(200);
    });

    it('answers 400 to a filter, a sort, a populate filter and a search on a hidden field, and lets through what the lists name', async () => {
      // folder's find fields exclude `name`, and note's find fields exclude `secret`
      for (const qs of [
        'filters[secret][$eq]=x',
        'sort=secret',
        'populate[folder][filters][name]=x',
        '_q=x',
      ]) {
        const res = await get(`/api/notes?${qs}`);

        expect({ qs, status: res.statusCode }).toEqual({ qs, status: 400 });
      }

      // `fields=` naming a hidden field is not an error: the field is not there
      const res = await get('/api/notes?filters[title][$eq]=first&sort=title&fields=title,secret');

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).not.toHaveProperty('secret');
    });

    it('answers 400 beyond the populate depth limit, naming the type', async () => {
      await grant(
        ...GRANTS.filter((permission) => permission.action !== `${NOTE_UID}.find`),
        fieldsRow(`${NOTE_UID}.find`, NOTE_UID, NOTE_FIND, 1)
      );

      try {
        const within = await get('/api/notes?populate=folder');

        expect(within.statusCode).toBe(200);

        const beyond = await get('/api/notes?populate[folder][populate][notes]=true');

        expect(beyond.statusCode).toBe(400);
        expect(beyond.body.error.message).toContain('api::note.note');
      } finally {
        await grant(...GRANTS);
      }
    });
  });

  describe('the drafts gate', () => {
    /** Every article, tag, shelf and the homepage, published or not as the route allows; no draft reads */
    const READS = [
      unconditioned(`${ARTICLE_UID}.find`, ARTICLE_UID),
      unconditioned(`${ARTICLE_UID}.findOne`, ARTICLE_UID),
      unconditioned(`${TAG_UID}.find`, TAG_UID),
      unconditioned(`${TAG_UID}.findOne`, TAG_UID),
      unconditioned(`${SHELF_UID}.find`, SHELF_UID),
      unconditioned(`${SHELF_UID}.findOne`, SHELF_UID),
      unconditioned(`${HOMEPAGE_UID}.find`, HOMEPAGE_UID),
    ];
    const READ_ARTICLE_DRAFTS = unconditioned(`${ARTICLE_UID}.read-drafts`, ARTICLE_UID);
    const READ_TAG_DRAFTS = unconditioned(`${TAG_UID}.read-drafts`, TAG_UID);
    const DRAFT_TAG = 'a-draft-tag';
    const PUBLISHED_TAG = 'a-published-tag';

    let a: { token: string; documentId: string };
    let b: { token: string; documentId: string };
    /** A's draft (never published), tagged with a draft-only tag */
    let draftOfA: string;
    /** B's draft (never published) */
    let draftOfB: string;
    /** A published article with no author, tagged with a published tag */
    let published: string;
    /** A shelf holding all three articles, every version of each */
    let shelf: string;

    const get = (url: string, caller: { token: string } = a) =>
      rq.get(url, { headers: bearer(caller.token) });

    const documentIdsOf = (res: { body: { data: Array<{ documentId: string }> } }) =>
      res.body.data.map(({ documentId }) => documentId).sort();

    beforeAll(async () => {
      await reset();
      await setRolePermissions(ctx.server, 'public', [
        unconditioned(`${ARTICLE_UID}.find`, ARTICLE_UID),
      ]);
      await grant(...READS);

      a = await createSignedInUser('drafts-a@example.com');
      b = await createSignedInUser('drafts-b@example.com');

      const draftTag = await data.documents(TAG_UID).create({ data: { name: DRAFT_TAG } });
      const publishedTag = await data
        .documents(TAG_UID)
        .create({ data: { name: PUBLISHED_TAG }, status: 'published' });

      draftOfA = (
        await data.documents(ARTICLE_UID).create({
          data: {
            title: 'draft of a',
            author: { connect: [{ documentId: a.documentId }] },
            tags: { connect: [{ documentId: draftTag.documentId }] },
          },
        })
      ).documentId;

      draftOfB = (
        await data.documents(ARTICLE_UID).create({
          data: { title: 'draft of b', author: { connect: [{ documentId: b.documentId }] } },
        })
      ).documentId;

      published = (
        await data.documents(ARTICLE_UID).create({
          data: {
            title: 'published',
            tags: { connect: [{ documentId: publishedTag.documentId }] },
          },
          status: 'published',
        })
      ).documentId;

      shelf = (
        await data.documents(SHELF_UID).create({
          data: {
            name: 'shelf',
            articles: {
              connect: [
                { documentId: draftOfA },
                { documentId: draftOfB },
                { documentId: published },
              ],
            },
          },
        })
      ).documentId;

      // Published: its draft links to both tags' drafts, its published version to the published tag
      await data.documents(HOMEPAGE_UID).create({
        data: {
          title: 'home',
          tags: {
            connect: [{ documentId: draftTag.documentId }, { documentId: publishedTag.documentId }],
          },
          shelf: { connect: [{ documentId: shelf }] },
        },
        status: 'published',
      });
    });

    beforeEach(async () => {
      await grant(...READS);
    });

    it('answers 403 DRAFT_READ_FORBIDDEN to every way of asking for drafts without read-drafts, to Public too', async () => {
      for (const qs of [
        'status=draft',
        'hasPublishedVersion=false',
        'publicationFilter=never-published',
        // What the Document Service reads as a draft
        'status=',
        'status=DRAFT',
        'status[0]=draft',
      ]) {
        const res = await get(`/api/articles?${qs}`);

        expect({ qs, status: res.statusCode, body: res.body }).toEqual({
          qs,
          status: 403,
          body: draftsForbidden(ARTICLE_UID),
        });
      }

      const one = await get(`/api/articles/${draftOfA}?status=draft`);
      const anonymous = await rq.get('/api/articles?status=draft');

      expect(one.statusCode).toBe(403);
      expect(one.body).toEqual(draftsForbidden(ARTICLE_UID));
      expect(anonymous.statusCode).toBe(403);
      expect(anonymous.body).toEqual(draftsForbidden(ARTICLE_UID));
    });

    it('returns drafts with read-drafts, and only the ones its condition allows', async () => {
      await grant(...READS, READ_ARTICLE_DRAFTS);

      const all = await get('/api/articles?status=draft&pagination[pageSize]=100');

      expect(all.statusCode).toBe(200);
      expect(documentIdsOf(all)).toEqual([draftOfA, draftOfB, published].sort());
      expect(
        all.body.data.every((entry: { publishedAt: unknown }) => entry.publishedAt === null)
      ).toBe(true);

      // find is unconditioned; read-drafts is is-owner(author): only A's drafts
      await grant(...READS, owned(`${ARTICLE_UID}.read-drafts`, ARTICLE_UID, 'author'));

      const ofA = await get('/api/articles?status=draft&pagination[pageSize]=100', a);
      const ofB = await get('/api/articles?status=draft&pagination[pageSize]=100', b);
      const missing = await get(`/api/articles/${draftOfB}?status=draft`, a);

      expect(ofA.statusCode).toBe(200);
      expect(documentIdsOf(ofA)).toEqual([draftOfA]);
      expect(documentIdsOf(ofB)).toEqual([draftOfB]);
      expect(missing.statusCode).toBe(404);
      // Published reads are untouched by the read-drafts condition
      expect(documentIdsOf(await get('/api/articles', a))).toEqual([published]);
    });

    it('refuses populating or filtering tag drafts without read-drafts on tags, and allows both with read-drafts on both types', async () => {
      await grant(...READS, READ_ARTICLE_DRAFTS);

      for (const qs of [
        'populate=tags',
        'populate=*',
        'populate[tags][fields][0]=name',
        `filters[tags][name][$eq]=${DRAFT_TAG}`,
        `filters[$or][0][tags][name][$eq]=${DRAFT_TAG}`,
        'sort=tags.name',
      ]) {
        const res = await get(`/api/articles?status=draft&${qs}`);

        expect({ qs, status: res.statusCode, body: res.body }).toEqual({
          qs,
          status: 403,
          body: draftsForbidden(TAG_UID),
        });
      }

      await grant(...READS, READ_ARTICLE_DRAFTS, READ_TAG_DRAFTS);

      const populated = await get(
        `/api/articles?status=draft&populate=tags&filters[documentId][$eq]=${draftOfA}`
      );
      const filtered = await get(
        `/api/articles?status=draft&filters[tags][name][$eq]=${DRAFT_TAG}&pagination[pageSize]=100`
      );

      expect(populated.statusCode).toBe(200);
      expect(populated.body.data).toHaveLength(1);
      expect(populated.body.data[0].tags.map((tag: { name: string }) => tag.name)).toEqual([
        DRAFT_TAG,
      ]);
      expect(filtered.statusCode).toBe(200);
      expect(documentIdsOf(filtered)).toEqual([draftOfA]);
    });

    it('keeps published reads unchanged', async () => {
      const list = await get('/api/articles?populate=tags');
      const explicit = await get('/api/articles?status=published&populate=tags');
      const one = await get(`/api/articles/${published}`);

      expect(list.statusCode).toBe(200);
      expect(documentIdsOf(list)).toEqual([published]);
      // Populated relations are published for a caller without read-drafts
      expect(list.body.data[0].tags).toEqual([
        expect.objectContaining({ name: PUBLISHED_TAG, publishedAt: expect.any(String) }),
      ]);
      expect(explicit.body.data).toEqual(list.body.data);
      expect(one.statusCode).toBe(200);
      expect(one.body.data.documentId).toBe(published);
      // No draft is listed or reachable through a filter
      expect(
        documentIdsOf(await get(`/api/articles?filters[tags][name][$eq]=${DRAFT_TAG}`))
      ).toEqual([]);
      expect((await get(`/api/articles/${draftOfA}`)).statusCode).toBe(404);
    });

    it("lets a create ask for a draft without read-drafts, and gates the tags a draft write populates or filters, not the write's own draft", async () => {
      await grant(
        ...READS,
        unconditioned(`${ARTICLE_UID}.create`, ARTICLE_UID),
        unconditioned(`${ARTICLE_UID}.update`, ARTICLE_UID)
      );

      // A create asks for a draft
      const draft = await rq.post('/api/articles?status=draft', {
        headers: bearer(a.token),
        body: { data: { title: 'written as a draft' } },
      });

      expect(draft.statusCode).toBe(201);
      expect(draft.body.data.publishedAt).toBeNull();

      await data.documents(ARTICLE_UID).delete({ documentId: draft.body.data.documentId });

      const titleBefore = (await data.documents(ARTICLE_UID).findOne({ documentId: draftOfA }))
        .title;

      for (const qs of [
        'status=draft&populate=tags',
        'status=draft&populate[tags][fields][0]=name',
        `status=draft&filters[tags][name][$eq]=${DRAFT_TAG}`,
      ]) {
        const updated = await rq.put(`/api/articles/${draftOfA}?${qs}`, {
          headers: bearer(a.token),
          body: { data: { title: 'changed through a refused write' } },
        });

        const created = await rq.post(`/api/articles?${qs}`, {
          headers: bearer(a.token),
          body: { data: { title: 'refused create' } },
        });

        expect(updated.statusCode).toBe(403);
        expect(updated.body).toEqual(draftsForbidden(TAG_UID));
        expect(created.statusCode).toBe(403);
        expect(created.body).toEqual(draftsForbidden(TAG_UID));
      }

      // Refused before anything was written
      expect((await data.documents(ARTICLE_UID).findOne({ documentId: draftOfA })).title).toBe(
        titleBefore
      );
      expect(
        await data.documents(ARTICLE_UID).count({ filters: { title: 'refused create' } })
      ).toBe(0);

      // The written draft itself comes back without read-drafts on articles
      const own = await rq.put(`/api/articles/${draftOfA}?status=draft`, {
        headers: bearer(a.token),
        body: { data: { title: titleBefore } },
      });

      expect(own.statusCode).toBe(200);
      expect(own.body.data).toMatchObject({ documentId: draftOfA, publishedAt: null });

      // With read-drafts on tags, the draft's tags come back
      await grant(...READS, READ_TAG_DRAFTS, unconditioned(`${ARTICLE_UID}.update`, ARTICLE_UID));

      const withTags = await rq.put(`/api/articles/${draftOfA}?status=draft&populate=tags`, {
        headers: bearer(a.token),
        body: { data: { title: titleBefore } },
      });

      expect(withTags.statusCode).toBe(200);
      expect(withTags.body.data.tags.map((tag: { name: string }) => tag.name)).toEqual([DRAFT_TAG]);
    });

    describe('a single type', () => {
      const homepageDraftTitle = async () =>
        (await data.documents(HOMEPAGE_UID).findFirst({ status: 'draft' })).title;

      it('answers 403 to a draft read without read-drafts, and reads published tags only', async () => {
        const draft = await get('/api/homepage?status=draft');
        const read = await get('/api/homepage?populate=tags');

        expect(draft.statusCode).toBe(403);
        expect(draft.body).toEqual(draftsForbidden(HOMEPAGE_UID));
        expect(read.statusCode).toBe(200);
        expect(read.body.data.title).toBe('home');
        expect(read.body.data.tags).toEqual([
          expect.objectContaining({ name: PUBLISHED_TAG, publishedAt: expect.any(String) }),
        ]);
      });

      it("gates the tags a draft write populates, not the write's own draft", async () => {
        await grant(...READS, unconditioned(`${HOMEPAGE_UID}.update`, HOMEPAGE_UID));

        const refused = await rq.put('/api/homepage?status=draft&populate=tags', {
          headers: bearer(a.token),
          body: { data: { title: 'changed through a refused write' } },
        });

        expect(refused.statusCode).toBe(403);
        expect(refused.body).toEqual(draftsForbidden(TAG_UID));
        // Refused before anything was written
        expect(await homepageDraftTitle()).toBe('home');

        // With read-drafts on tags, the draft comes back with its tags: drafts of both
        await grant(
          ...READS,
          READ_TAG_DRAFTS,
          unconditioned(`${HOMEPAGE_UID}.update`, HOMEPAGE_UID)
        );

        const own = await rq.put('/api/homepage?status=draft&populate=tags', {
          headers: bearer(a.token),
          body: { data: { title: 'home' } },
        });

        expect(own.statusCode).toBe(200);
        expect(own.body.data).toMatchObject({ title: 'home', publishedAt: null });
        expect(own.body.data.tags.map((tag: { name: string }) => tag.name).sort()).toEqual(
          [DRAFT_TAG, PUBLISHED_TAG].sort()
        );
      });
    });

    describe('a relation filter or sort from a type without draft & publish', () => {
      const shelvesWhere = async (title: string, caller = a) =>
        documentIdsOf(
          await get(
            `/api/shelves?filters[articles][title][$eq]=${encodeURIComponent(title)}`,
            caller
          )
        );

      it("matches the articles' published versions only without read-drafts, and the drafts read-drafts allows, and only those", async () => {
        // The shelf links to every version of each article; the status filter skips the join
        expect(await shelvesWhere('draft of a')).toEqual([]);
        expect(await shelvesWhere('draft of b')).toEqual([]);
        expect(await shelvesWhere('published')).toEqual([shelf]);

        await grant(...READS, owned(`${ARTICLE_UID}.read-drafts`, ARTICLE_UID, 'author'));

        expect(await shelvesWhere('draft of a', a)).toEqual([shelf]);
        expect(await shelvesWhere('draft of b', a)).toEqual([]);
        expect(await shelvesWhere('published', a)).toEqual([shelf]);

        await grant(...READS, READ_ARTICLE_DRAFTS);

        expect(await shelvesWhere('draft of b', a)).toEqual([shelf]);
      });

      it('applies at a crossing below the root, and refuses a sort through the articles without read-drafts', async () => {
        const homepageWhere = (title: string) =>
          get(`/api/homepage?filters[shelf][articles][title][$eq]=${encodeURIComponent(title)}`);

        // No match leaves the single type with no document to return
        expect((await homepageWhere('draft of a')).statusCode).toBe(404);
        expect((await homepageWhere('published')).statusCode).toBe(200);

        const refused = await get('/api/shelves?sort=articles.title');

        expect(refused.statusCode).toBe(400);
        expect(refused.body.error).toMatchObject({
          name: 'ValidationError',
          details: { key: 'articles', param: 'sort' },
        });

        await grant(...READS, READ_ARTICLE_DRAFTS);

        expect((await homepageWhere('draft of a')).statusCode).toBe(200);
        expect((await get('/api/shelves?sort=articles.title')).statusCode).toBe(200);
      });
    });
  });

  describe('the conditional fields of a populated target read with `fields`', () => {
    /** Articles list their title and body only when the title starts with "ok" */
    const GRANTS = [
      unconditioned(`${SHELF_UID}.find`, SHELF_UID),
      row(`${ARTICLE_UID}.find`, ARTICLE_UID, { fields: ['title', 'body'] }, [TITLE_STARTS_OK]),
      unconditioned(`${ARTICLE_UID}.read-drafts`, ARTICLE_UID),
    ];
    const POPULATE = 'populate[articles][fields][0]=title&populate[articles][fields][1]=body';

    let a: { token: string };
    let shelf: string;
    let matching: string;
    let other: string;

    /** The shelf's populated articles by `documentId` */
    const articlesOf = async (query: string) => {
      const res = await rq.get(`/api/shelves?${query}`, { headers: bearer(a.token) });

      expect(res.statusCode).toBe(200);

      const found = res.body.data.find((item: { documentId: string }) => item.documentId === shelf);

      return Object.fromEntries(
        (found.articles ?? []).map((article: Record<string, unknown>) => [
          article.documentId,
          article,
        ])
      ) as Record<string, Record<string, unknown>>;
    };

    beforeAll(async () => {
      await reset();
      await grant(...GRANTS);

      a = await createSignedInUser('populate-fields@example.com');

      matching = (
        await data.documents(ARTICLE_UID).create({
          data: { title: 'ok one', body: 'first body' },
          status: 'published',
        })
      ).documentId;

      other = (
        await data.documents(ARTICLE_UID).create({
          data: { title: 'no two', body: 'second body' },
          status: 'published',
        })
      ).documentId;

      shelf = (
        await data.documents(SHELF_UID).create({
          data: {
            name: 'fields shelf',
            articles: { connect: [{ documentId: matching }, { documentId: other }] },
          },
        })
      ).documentId;
    });

    it('keeps the fields of the condition for the entry that matches it, and the populate drops the one that does not', async () => {
      const articles = await articlesOf(POPULATE);

      expect(articles[matching]).toMatchObject({ title: 'ok one', body: 'first body' });
      expect(articles).not.toHaveProperty(other);
    });

    it('judges each version by its own row: the draft that matches keeps the fields, the published version that does not is left out', async () => {
      // The draft starts with "ok" and the published version does not: only the draft matches
      const draftOnly = (
        await data.documents(ARTICLE_UID).create({
          data: { title: 'ok draft', body: 'draft body' },
        })
      ).documentId;
      const changed = (
        await data.documents(ARTICLE_UID).create({
          data: { title: 'no published', body: 'published body' },
          status: 'published',
        })
      ).documentId;

      await data
        .documents(ARTICLE_UID)
        .update({ documentId: changed, data: { title: 'ok edited' } });
      await data.documents(SHELF_UID).update({
        documentId: shelf,
        data: { articles: { connect: [{ documentId: draftOnly }, { documentId: changed }] } },
      });

      const published = await articlesOf(POPULATE);
      const drafts = await articlesOf(`status=draft&${POPULATE}`);

      expect(published).not.toHaveProperty(draftOnly);
      expect(published).not.toHaveProperty(changed);
      expect(drafts[draftOnly]).toMatchObject({ title: 'ok draft', body: 'draft body' });
      expect(drafts[changed]).toMatchObject({ title: 'ok edited', body: 'published body' });
    });
  });
});
