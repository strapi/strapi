import type { UID } from '@strapi/types';

import { buildUsageCounts } from '../build-usage-counts';
import type { BuildUsageCountsOptions } from '../build-usage-counts';
import type { ReferencingVersion } from '../build-references-page';

const ARTICLE: UID.ContentType = 'api::article.article';
const PAGE: UID.ContentType = 'api::page.page';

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

const file = (id: number, folderPath: string | null = '/') => ({
  id,
  name: `file-${id}.jpg`,
  folderPath,
});

const build = (
  versions: ReferencingVersion[],
  { files = [], folders = [] }: Partial<BuildUsageCountsOptions> = {}
) => buildUsageCounts(versions, { files, folders });

describe('buildUsageCounts', () => {
  test('returns zeros for an empty selection', () => {
    expect(build([])).toEqual({
      data: { files: [], folders: [] },
      meta: {
        counts: { assets: 0, usedAssets: 0, total: 0, published: 0, requiredField: 0 },
      },
    });
  });

  test('counts a used and an unused file, in the order of the request', () => {
    const { data, meta } = build(
      [
        version({ id: 1, documentId: 'doc-1', fileIds: [2] }),
        version({ id: 2, documentId: 'doc-2', fileIds: [2] }),
      ],
      { files: [file(2), file(1)] }
    );

    expect(data.files).toEqual([
      { id: 2, name: 'file-2.jpg', documents: 2 },
      { id: 1, name: 'file-1.jpg', documents: 0 },
    ]);
    expect(meta.counts).toEqual({
      assets: 2,
      usedAssets: 1,
      total: 2,
      published: 0,
      requiredField: 0,
    });
  });

  test('counts the versions and locales of a document once', () => {
    const { data, meta } = build(
      [
        version({ id: 1, locale: 'en', isPublished: true }),
        version({ id: 2, locale: 'en' }),
        version({ id: 3, locale: 'fr' }),
      ],
      { files: [file(1)] }
    );

    expect(data.files).toEqual([{ id: 1, name: 'file-1.jpg', documents: 1 }]);
    expect(meta.counts).toMatchObject({ total: 1, published: 1 });
  });

  test('keys documents by content type and document id', () => {
    const { meta } = build(
      [
        version({ id: 1, contentTypeUid: ARTICLE, documentId: 'same' }),
        version({ id: 1, contentTypeUid: PAGE, documentId: 'same' }),
      ],
      { files: [file(1)] }
    );

    expect(meta.counts.total).toBe(2);
  });

  test('counts a document using several selected files once in the totals', () => {
    const { data, meta } = build(
      [
        version({ id: 1, documentId: 'doc-1', fileIds: [1, 2] }),
        version({ id: 2, documentId: 'doc-2', fileIds: [2] }),
      ],
      { files: [file(1), file(2)] }
    );

    expect(data.files.map(({ documents }) => documents)).toEqual([1, 2]);
    expect(meta.counts).toMatchObject({ usedAssets: 2, total: 2 });
  });

  test('only counts as published the documents with a published version using a file', () => {
    const { meta } = build(
      [
        version({ id: 1, documentId: 'published', isPublished: true }),
        version({ id: 2, documentId: 'published' }),
        version({ id: 3, documentId: 'draft-only', localeHasPublishedVersion: true }),
      ],
      { files: [file(1)] }
    );

    expect(meta.counts).toMatchObject({ total: 2, published: 1 });
  });

  test('counts the documents using a file in a required field', () => {
    const { meta } = build(
      [
        version({ id: 1, documentId: 'required', requiredField: true }),
        version({ id: 2, documentId: 'required', locale: 'fr' }),
        version({ id: 3, documentId: 'optional' }),
      ],
      { files: [file(1)] }
    );

    expect(meta.counts).toMatchObject({ total: 2, requiredField: 1 });
  });

  test('lists the used files of a folder and counts its unique documents', () => {
    const { data, meta } = build(
      [
        version({ id: 1, documentId: 'doc-1', fileIds: [7, 8] }),
        version({ id: 2, documentId: 'doc-2', fileIds: [8] }),
      ],
      {
        folders: [
          {
            id: 4,
            path: '/1',
            assets: 3,
            // A file referenced by an orphaned component row only: used in the join table, but
            // by no document
            files: [file(7), file(8), file(9)],
          },
        ],
      }
    );

    expect(data.folders).toEqual([
      {
        id: 4,
        assets: 3,
        documents: 2,
        usedFiles: [
          { id: 7, name: 'file-7.jpg', documents: 1 },
          { id: 8, name: 'file-8.jpg', documents: 2 },
        ],
      },
    ]);
    expect(meta.counts).toMatchObject({ assets: 3, usedAssets: 2, total: 2 });
  });

  test('returns a folder without any used file', () => {
    const { data, meta } = build([], {
      folders: [{ id: 4, path: '/1', assets: 5, files: [] }],
    });

    expect(data.folders).toEqual([{ id: 4, assets: 5, documents: 0, usedFiles: [] }]);
    expect(meta.counts).toMatchObject({ assets: 5, usedAssets: 0, total: 0 });
  });

  test('counts a file selected directly and through a folder once', () => {
    const { data, meta } = build([version({ fileIds: [7] })], {
      files: [file(7, '/1/2'), file(1, '/10')],
      folders: [{ id: 4, path: '/1', assets: 3, files: [file(7)] }],
    });

    expect(data.files).toEqual([
      { id: 7, name: 'file-7.jpg', documents: 1 },
      { id: 1, name: 'file-1.jpg', documents: 0 },
    ]);
    expect(data.folders[0]).toMatchObject({ documents: 1 });
    // `/10` is not inside `/1`
    expect(meta.counts).toMatchObject({ assets: 4, usedAssets: 1, total: 1 });
  });

  test('counts a file without a folder path as a root file, outside the selected folders', () => {
    const { data, meta } = build([version({ fileIds: [1] })], {
      files: [file(1, null)],
      folders: [{ id: 4, path: '/1', assets: 3, files: [] }],
    });

    expect(data.files).toEqual([{ id: 1, name: 'file-1.jpg', documents: 1 }]);
    expect(meta.counts).toMatchObject({ assets: 4, usedAssets: 1, total: 1 });
  });

  test('counts the assets of a subfolder selected with its parent once', () => {
    const { data, meta } = build([version({ fileIds: [7] })], {
      folders: [
        { id: 5, path: '/1/2', assets: 2, files: [file(7)] },
        { id: 4, path: '/1', assets: 3, files: [file(7)] },
        { id: 6, path: '/3', assets: 1, files: [] },
      ],
    });

    expect(data.folders.map(({ id, assets, documents }) => ({ id, assets, documents }))).toEqual([
      { id: 5, assets: 2, documents: 1 },
      { id: 4, assets: 3, documents: 1 },
      { id: 6, assets: 1, documents: 0 },
    ]);
    expect(meta.counts).toMatchObject({ assets: 4, usedAssets: 1, total: 1 });
  });

  test('matches file ids whatever their type', () => {
    const { data } = build([version({ fileIds: ['1'] })], { files: [file(1)] });

    expect(data.files[0].documents).toBe(1);
  });
});
