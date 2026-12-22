import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, fixture, type Rq } from './utils/upload-files';

/**
 * `findReferencingVersions` of the upload `assetReferences` service: the entry versions that
 * reference a file through a media field, directly or through components and dynamic zones,
 * whatever their status or locale.
 */
const ARTICLE_UID: UID.ContentType = 'api::refs-article.refs-article';
const NOTE_UID: UID.ContentType = 'api::refs-note.refs-note';
const SEO_UID: UID.Component = 'default.refs-seo';
const WRAPPER_UID: UID.Component = 'default.refs-wrapper';

const localized = { pluginOptions: { i18n: { localized: true } } };

interface Version {
  id: Data.ID;
  documentId: Data.DocumentID;
  updatedAt: string;
  title: string | null;
  locale: string | null;
  isPublished: boolean;
  fields: { path: string; requiredField: boolean }[];
  fileIds: Data.ID[];
  [key: string]: unknown;
}

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-asset-references',
    scaffold(app) {
      scaffoldComponent(app, {
        uid: SEO_UID,
        displayName: 'refs-seo',
        attributes: {
          image: { type: 'media', multiple: false, required: true },
        },
      });
      scaffoldComponent(app, {
        uid: WRAPPER_UID,
        displayName: 'refs-wrapper',
        attributes: {
          seo: { type: 'component', component: SEO_UID },
        },
      });
      scaffoldContentType(app, {
        singularName: 'refs-article',
        pluralName: 'refs-articles',
        displayName: 'Refs article',
        draftAndPublish: true,
        ...localized,
        attributes: {
          title: { type: 'string', ...localized },
          cover: { type: 'media', multiple: false, required: true, ...localized },
          gallery: { type: 'media', multiple: true, ...localized },
          seo: { type: 'component', component: SEO_UID, ...localized },
          wrapper: { type: 'component', component: WRAPPER_UID, ...localized },
          sections: { type: 'dynamiczone', components: [SEO_UID], ...localized },
        },
      });
      scaffoldContentType(app, {
        singularName: 'refs-note',
        pluralName: 'refs-notes',
        displayName: 'Refs note',
        draftAndPublish: false,
        attributes: {
          title: { type: 'string' },
          attachment: { type: 'media', multiple: false },
        },
      });
      scaffoldServerScript(app, path.join(__dirname, 'server/asset-references.js'));
    },
    seed: {
      locales: [{ code: 'fr', name: 'French (fr)' }],
      adminUsers: [SUPER_ADMIN],
    },
  });
});

afterAll(stopAllServers);

describe('Upload - asset references', () => {
  let rq: Rq;

  // file name -> file id
  const files: Record<string, Data.ID> = {};

  const upload = async (name: string) => {
    const res = await rq({
      method: 'POST',
      url: '/upload',
      formData: { files: fixture('rec.jpg'), fileInfo: JSON.stringify({ name }) },
    });
    expect(res.statusCode).toBe(201);

    files[name] = res.body[0].id;
  };

  const findReferencingVersions = (...names: string[]) =>
    runInServer<Version[]>(ctx.server, 'asset-references', 'findReferencingVersions', {
      fileIds: names.map((name) => files[name]),
    });

  // Ids and timestamps change on each run, and the fields and files have tests of their own
  const withoutVolatileKeys = ({
    id: _id,
    documentId: _documentId,
    updatedAt: _updatedAt,
    fields: _fields,
    fileIds: _fileIds,
    ...version
  }: Version) => version;

  const findVersions = async (...names: string[]) =>
    (await findReferencingVersions(...names))
      .map(withoutVolatileKeys)
      .sort(
        (a, b) =>
          String(a.title).localeCompare(String(b.title)) ||
          String(a.locale).localeCompare(String(b.locale)) ||
          Number(a.isPublished) - Number(b.isPublished)
      );

  const article = (overrides: Record<string, unknown>) => ({
    contentTypeUid: ARTICLE_UID,
    locale: 'en',
    isPublished: false,
    localeHasPublishedVersion: false,
    requiredField: false,
    ...overrides,
  });

  const draftAndPublished = (overrides: Record<string, unknown>) => [
    article({ localeHasPublishedVersion: true, ...overrides }),
    article({ isPublished: true, localeHasPublishedVersion: true, ...overrides }),
  ];

  const createArticle = (locale: string, data: Record<string, unknown>) =>
    documents<{ documentId: Data.DocumentID }>(ctx.server, ARTICLE_UID, 'create', { locale, data });

  const publish = (documentId: Data.DocumentID, locale: string) =>
    documents(ctx.server, ARTICLE_UID, 'publish', { documentId, locale });

  beforeAll(async () => {
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    for (const name of [
      'filler.jpg',
      'unused.jpg',
      'cover.jpg',
      'gallery.jpg',
      'seo.jpg',
      'nested.jpg',
      'dynamic-zone.jpg',
      'locales.jpg',
      'modified.jpg',
      'note.jpg',
      'orphan.jpg',
    ]) {
      await upload(name);
    }

    // Published in en: the draft and the published versions both reference the files
    const published = await createArticle('en', {
      title: 'Published',
      cover: files['cover.jpg'],
      gallery: [files['gallery.jpg'], files['filler.jpg']],
      seo: { image: files['seo.jpg'] },
      wrapper: { seo: { image: files['nested.jpg'] } },
      sections: [{ __component: SEO_UID, image: files['dynamic-zone.jpg'] }],
    });
    await publish(published.documentId, 'en');

    // Published in en, and a never published fr draft
    const localizedDocument = await createArticle('en', {
      title: 'Localized',
      cover: files['filler.jpg'],
      gallery: [files['locales.jpg']],
    });
    await publish(localizedDocument.documentId, 'en');
    await documents(ctx.server, ARTICLE_UID, 'update', {
      documentId: localizedDocument.documentId,
      locale: 'fr',
      data: { title: 'Localisé', cover: files['filler.jpg'], gallery: [files['locales.jpg']] },
    });

    // Published without the file, which only its draft references afterwards
    const modified = await createArticle('en', { title: 'Modified', cover: files['filler.jpg'] });
    await publish(modified.documentId, 'en');
    await documents(ctx.server, ARTICLE_UID, 'update', {
      documentId: modified.documentId,
      locale: 'en',
      data: { gallery: [files['modified.jpg']] },
    });

    await documents(ctx.server, NOTE_UID, 'create', {
      data: { title: 'Note', attachment: files['note.jpg'] },
    });

    // `deleteMany` of the query engine leaves the components of the entry behind
    const orphan = await createArticle('en', {
      title: 'Orphan',
      cover: files['filler.jpg'],
      seo: { image: files['orphan.jpg'] },
    });
    await queryDb(ctx.server, ARTICLE_UID, 'deleteMany', {
      where: { documentId: orphan.documentId },
    });
  });

  test('returns nothing for an unused file', async () => {
    expect(await findVersions('unused.jpg')).toEqual([]);
  });

  test('returns the draft and published versions referencing the file directly', async () => {
    const versions = await findReferencingVersions('gallery.jpg');

    expect(versions).toHaveLength(2);
    expect(versions[0].documentId).toEqual(versions[1].documentId);
    expect(versions.every(({ updatedAt }) => updatedAt)).toBe(true);
    expect(await findVersions('gallery.jpg')).toEqual(draftAndPublished({ title: 'Published' }));
  });

  test.each([
    ['a required single media field', 'cover.jpg'],
    ['a required media field of a component', 'seo.jpg'],
    ['a required media field of a nested component', 'nested.jpg'],
    ['a required media field of a dynamic zone component', 'dynamic-zone.jpg'],
  ])('resolves %s to its entry, flagged as required', async (_, name) => {
    expect(await findVersions(name)).toEqual(
      draftAndPublished({ title: 'Published', requiredField: true })
    );
  });

  test.each([
    ['cover.jpg', 'cover'],
    ['seo.jpg', 'seo.image'],
    ['nested.jpg', 'wrapper.seo.image'],
    // Field permissions treat a dynamic zone as a whole
    ['dynamic-zone.jpg', 'sections'],
  ])('tells the attribute holding %s, from the entry: %s', async (name, fieldPath) => {
    const versions = await findReferencingVersions(name);

    expect(versions.map(({ fields }) => fields)).toEqual([
      [{ path: fieldPath, requiredField: true }],
      [{ path: fieldPath, requiredField: true }],
    ]);
  });

  test('returns every locale, published or draft only', async () => {
    expect(await findVersions('locales.jpg')).toEqual([
      article({ title: 'Localisé', locale: 'fr' }),
      ...draftAndPublished({ title: 'Localized' }),
    ]);
  });

  test('tells that the locale of a draft has a published version without the file', async () => {
    expect(await findVersions('modified.jpg')).toEqual([
      article({ title: 'Modified', localeHasPublishedVersion: true }),
    ]);
  });

  test('treats the entries of a content type without draft and publish as published', async () => {
    expect(await findVersions('note.jpg')).toEqual([
      {
        contentTypeUid: NOTE_UID,
        locale: null,
        isPublished: true,
        localeHasPublishedVersion: true,
        title: 'Note',
        requiredField: false,
      },
    ]);
  });

  test('ignores a component row left behind by a deleted entry', async () => {
    const references = await runInServer<number>(
      ctx.server,
      'asset-references',
      'countFileReferences',
      { fileId: files['orphan.jpg'] }
    );

    expect(references).toBe(1);
    expect(await findVersions('orphan.jpg')).toEqual([]);
  });

  test('returns the versions referencing any of several files', async () => {
    expect(await findVersions('gallery.jpg', 'modified.jpg', 'unused.jpg')).toEqual([
      article({ title: 'Modified', localeHasPublishedVersion: true }),
      ...draftAndPublished({ title: 'Published' }),
    ]);
  });

  test('tells which of the files each version references', async () => {
    const versions = await findReferencingVersions(
      'cover.jpg',
      'seo.jpg',
      'locales.jpg',
      'unused.jpg'
    );
    const fileIdsByTitle = (title: string) =>
      versions
        .filter((version) => version.title === title)
        .map(({ fileIds }) => [...fileIds].sort((a, b) => Number(a) - Number(b)));

    const sorted = (...names: string[]) =>
      names.map((name) => files[name]).sort((a, b) => Number(a) - Number(b));

    // Through a direct media field and through a component
    expect(fileIdsByTitle('Published')).toEqual([
      sorted('cover.jpg', 'seo.jpg'),
      sorted('cover.jpg', 'seo.jpg'),
    ]);
    expect(fileIdsByTitle('Localized')).toEqual([sorted('locales.jpg'), sorted('locales.jpg')]);
    expect(fileIdsByTitle('Localisé')).toEqual([sorted('locales.jpg')]);
  });
});
