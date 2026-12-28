import type { UID } from '@strapi/types';

import { buildReferencesPage } from '../build-references-page';
import type { ReferencingVersion } from '../build-references-page';

const ARTICLE: UID.ContentType = 'api::article.article';
const PAGE: UID.ContentType = 'api::page.page';
const SECRET: UID.ContentType = 'api::secret.secret';

const displayNames: Record<string, string> = {
  [ARTICLE]: 'Article',
  [PAGE]: 'Page',
  [SECRET]: 'Secret',
};

const version = (overrides: Partial<ReferencingVersion>): ReferencingVersion => ({
  contentTypeUid: ARTICLE,
  id: 1,
  documentId: 'doc-1',
  locale: null,
  isPublished: false,
  localeHasPublishedVersion: false,
  updatedAt: '2026-11-01T00:00:00.000Z',
  title: 'Title',
  requiredField: false,
  fields: [{ path: 'cover', requiredField: false }],
  fileIds: [1],
  ...overrides,
});

const build = (
  versions: ReferencingVersion[],
  overrides: Partial<Parameters<typeof buildReferencesPage>[1]> = {}
) =>
  buildReferencesPage(versions, {
    canRead: ({ contentTypeUid }) => contentTypeUid !== SECRET,
    defaultLocale: 'en',
    getDisplayName: (uid) => displayNames[uid],
    page: 1,
    pageSize: 10,
    ...overrides,
  });

describe('buildReferencesPage', () => {
  test('returns an empty page when nothing references the asset', () => {
    expect(build([])).toEqual({
      data: [],
      meta: {
        pagination: { page: 1, pageSize: 10, pageCount: 0, total: 0 },
        counts: { total: 0, published: 0, modified: 0, draft: 0, hidden: 0 },
      },
    });
  });

  test('groups the versions of a document into one item with one version per locale', () => {
    const { data } = build([
      version({ locale: 'en', isPublished: true, localeHasPublishedVersion: true }),
      version({ locale: 'en', isPublished: false, localeHasPublishedVersion: true }),
      version({ locale: 'fr', isPublished: false, localeHasPublishedVersion: true }),
      version({ locale: 'de', isPublished: false, localeHasPublishedVersion: false }),
    ]);

    expect(data).toEqual([
      {
        documentId: 'doc-1',
        contentType: { uid: ARTICLE, displayName: 'Article' },
        title: 'Title',
        status: 'published',
        requiredField: false,
        versions: [
          { locale: 'de', status: 'draft' },
          { locale: 'en', status: 'published' },
          { locale: 'fr', status: 'modified' },
        ],
      },
    ]);
  });

  test.each([
    ['published', [{ isPublished: true, localeHasPublishedVersion: true }]],
    ['modified', [{ isPublished: false, localeHasPublishedVersion: true }]],
    ['draft', [{ isPublished: false, localeHasPublishedVersion: false }]],
  ] as const)('gives a %s status to a locale', (status, rows) => {
    const { data } = build(rows.map((row) => version(row)));

    expect(data[0].versions).toEqual([{ locale: null, status }]);
    expect(data[0].status).toBe(status);
  });

  test('gives the document the most live status of its locales', () => {
    const { data } = build([
      version({ locale: 'en', localeHasPublishedVersion: false }),
      version({ locale: 'fr', localeHasPublishedVersion: true }),
    ]);

    expect(data[0].status).toBe('modified');
  });

  test('keeps documents of different content types apart even with the same documentId', () => {
    const { data } = build([version({}), version({ contentTypeUid: PAGE })]);

    expect(data.map((item) => item.contentType.uid).sort()).toEqual([ARTICLE, PAGE]);
  });

  describe('title', () => {
    test('comes from the default locale', () => {
      const { data } = build([
        version({ locale: 'de', title: 'Frühling' }),
        version({ locale: 'en', title: 'Spring' }),
      ]);

      expect(data[0].title).toBe('Spring');
    });

    test('comes from the first locale by code when the default locale does not use the asset', () => {
      const { data } = build([
        version({ locale: 'fr', title: 'Printemps' }),
        version({ locale: 'de', title: 'Frühling' }),
      ]);

      expect(data[0].title).toBe('Frühling');
    });

    test('comes from the draft when both versions of the locale use the asset', () => {
      const { data } = build([
        version({ isPublished: true, localeHasPublishedVersion: true, title: 'Old' }),
        version({ isPublished: false, localeHasPublishedVersion: true, title: 'New' }),
      ]);

      expect(data[0].title).toBe('New');
    });
  });

  test('flags requiredField when any version uses the asset in a required field', () => {
    const { data } = build([
      version({ locale: 'en' }),
      version({ locale: 'fr', requiredField: true }),
    ]);

    expect(data[0].requiredField).toBe(true);
  });

  describe('permissions', () => {
    test('counts documents of unreadable content types as hidden and never lists them', () => {
      const { data, meta } = build([
        version({ documentId: 'a' }),
        version({ contentTypeUid: SECRET, documentId: 'b' }),
        version({ contentTypeUid: SECRET, documentId: 'c' }),
      ]);

      expect(data.map((item) => item.documentId)).toEqual(['a']);
      expect(meta.counts).toEqual({ total: 3, published: 0, modified: 0, draft: 1, hidden: 2 });
    });

    test('drops the versions in unreadable locales', () => {
      const { data } = build(
        [
          version({ locale: 'en', isPublished: false, title: 'Spring', requiredField: false }),
          version({
            locale: 'fr',
            isPublished: true,
            localeHasPublishedVersion: true,
            title: 'Printemps',
            requiredField: true,
          }),
        ],
        { canRead: ({ locale }) => locale !== 'fr', defaultLocale: 'fr' }
      );

      expect(data[0]).toMatchObject({
        title: 'Spring',
        status: 'draft',
        requiredField: false,
        versions: [{ locale: 'en', status: 'draft' }],
      });
    });

    test('counts a document with no readable locale as hidden', () => {
      const { data, meta } = build([version({ locale: 'fr' })], {
        canRead: ({ locale }) => locale !== 'fr',
      });

      expect(data).toEqual([]);
      expect(meta.counts.hidden).toBe(1);
    });
  });

  describe('status and search', () => {
    const versions = [
      version({ documentId: 'p', title: 'Spring launch', isPublished: true }),
      version({ documentId: 'm', title: 'Summer', localeHasPublishedVersion: true }),
      version({ documentId: 'd', title: 'SPRING sale' }),
      version({ documentId: 'n', title: null }),
      version({ contentTypeUid: SECRET, documentId: 's' }),
    ];

    test('filter the list but not the counts', () => {
      const { data, meta } = build(versions, { status: 'draft', search: 'spring' });

      expect(data.map((item) => item.documentId)).toEqual(['d']);
      expect(meta.counts).toEqual({ total: 5, published: 1, modified: 1, draft: 2, hidden: 1 });
      expect(meta.pagination.total).toBe(1);
    });

    test('search is case-insensitive and never matches an empty title', () => {
      const { data } = build(versions, { search: 'SPRING' });

      expect(data.map((item) => item.documentId)).toEqual(['p', 'd']);
    });
  });

  test('sorts by status, then by last update most recent first, then by documentId', () => {
    const { data } = build([
      version({ documentId: 'draft-new', updatedAt: '2026-11-30T00:00:00.000Z' }),
      version({
        documentId: 'published-old',
        isPublished: true,
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
      version({ documentId: 'draft-tie-b', updatedAt: '2026-06-01T00:00:00.000Z' }),
      version({ documentId: 'draft-tie-a', updatedAt: '2026-06-01T00:00:00.000Z' }),
      version({
        documentId: 'modified',
        localeHasPublishedVersion: true,
        updatedAt: '2026-02-01T00:00:00.000Z',
      }),
    ]);

    expect(data.map((item) => item.documentId)).toEqual([
      'published-old',
      'modified',
      'draft-new',
      'draft-tie-a',
      'draft-tie-b',
    ]);
  });

  test('uses the most recent update among the versions that use the asset', () => {
    const { data } = build([
      version({ documentId: 'a', updatedAt: '2026-03-01T00:00:00.000Z' }),
      version({ documentId: 'b', locale: 'en', updatedAt: '2026-01-01T00:00:00.000Z' }),
      version({ documentId: 'b', locale: 'fr', updatedAt: '2026-05-01T00:00:00.000Z' }),
    ]);

    expect(data.map((item) => item.documentId)).toEqual(['b', 'a']);
  });

  test('paginates the filtered list', () => {
    const versions = Array.from({ length: 5 }, (_, index) =>
      version({ documentId: `doc-${index}`, updatedAt: `2026-0${index + 1}-01T00:00:00.000Z` })
    );

    const { data, meta } = build(versions, { page: 2, pageSize: 2 });

    expect(data.map((item) => item.documentId)).toEqual(['doc-2', 'doc-1']);
    expect(meta.pagination).toEqual({ page: 2, pageSize: 2, pageCount: 3, total: 5 });
  });
});
