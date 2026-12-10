import fs from 'fs';
import path from 'path';

import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';

/**
 * `findReferencingVersions` of the upload `assetReferences` service: the entry versions that
 * reference a file through a media field, directly or through components and dynamic zones,
 * whatever their status or locale.
 */
const ARTICLE_UID = 'api::refs-article.refs-article';
const NOTE_UID = 'api::refs-note.refs-note';
const SEO_UID = 'default.refs-seo';
const WRAPPER_UID = 'default.refs-wrapper';

const localized = { pluginOptions: { i18n: { localized: true } } };

const seoComponent = {
  displayName: 'refs-seo',
  attributes: {
    image: { type: 'media', multiple: false, required: true },
  },
};

const wrapperComponent = {
  displayName: 'refs-wrapper',
  attributes: {
    seo: { type: 'component', component: SEO_UID },
  },
};

const articleModel = {
  displayName: 'Refs article',
  singularName: 'refs-article',
  pluralName: 'refs-articles',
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
};

const noteModel = {
  displayName: 'Refs note',
  singularName: 'refs-note',
  pluralName: 'refs-notes',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    attachment: { type: 'media', multiple: false },
  },
};

describe('Upload - asset references', () => {
  const builder = createTestBuilder();
  let strapi: any;
  let rq: any;

  // file name -> file id
  const files: Record<string, number> = {};

  const upload = async (name: string) => {
    const res = await rq({
      method: 'POST',
      url: '/upload',
      formData: {
        files: fs.createReadStream(path.join(__dirname, 'utils/rec.jpg')),
        fileInfo: JSON.stringify({ name }),
      },
    });

    files[name] = res.body[0].id;
  };

  const findVersions = async (...names: string[]) => {
    const versions = await strapi
      .plugin('upload')
      .service('assetReferences')
      .findReferencingVersions(names.map((name) => files[name]));

    return versions
      .map(({ id, documentId, updatedAt, fields, ...version }: any) => version)
      .sort(
        (a: any, b: any) =>
          String(a.title).localeCompare(String(b.title)) ||
          String(a.locale).localeCompare(String(b.locale)) ||
          Number(a.isPublished) - Number(b.isPublished)
      );
  };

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

  beforeAll(async () => {
    await builder
      .addComponent(seoComponent)
      .addComponent(wrapperComponent)
      .addContentType(articleModel)
      .addContentType(noteModel)
      .build();

    strapi = await createStrapiInstance();
    rq = await createAuthRequest({ strapi });

    await rq({
      method: 'POST',
      url: '/i18n/locales',
      body: { code: 'fr', name: 'French (fr)', isDefault: false },
    });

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

    const documents = strapi.documents(ARTICLE_UID);

    // Published in en: the draft and the published versions both reference the files
    const published = await documents.create({
      locale: 'en',
      data: {
        title: 'Published',
        cover: files['cover.jpg'],
        gallery: [files['gallery.jpg'], files['filler.jpg']],
        seo: { image: files['seo.jpg'] },
        wrapper: { seo: { image: files['nested.jpg'] } },
        sections: [{ __component: SEO_UID, image: files['dynamic-zone.jpg'] }],
      },
    });
    await documents.publish({ documentId: published.documentId, locale: 'en' });

    // Published in en, and a never published fr draft
    const localizedDocument = await documents.create({
      locale: 'en',
      data: { title: 'Localized', cover: files['filler.jpg'], gallery: [files['locales.jpg']] },
    });
    await documents.publish({ documentId: localizedDocument.documentId, locale: 'en' });
    await documents.update({
      documentId: localizedDocument.documentId,
      locale: 'fr',
      data: { title: 'Localisé', cover: files['filler.jpg'], gallery: [files['locales.jpg']] },
    });

    // Published without the file, which only its draft references afterwards
    const modified = await documents.create({
      locale: 'en',
      data: { title: 'Modified', cover: files['filler.jpg'] },
    });
    await documents.publish({ documentId: modified.documentId, locale: 'en' });
    await documents.update({
      documentId: modified.documentId,
      locale: 'en',
      data: { gallery: [files['modified.jpg']] },
    });

    await strapi.documents(NOTE_UID).create({
      data: { title: 'Note', attachment: files['note.jpg'] },
    });

    // `deleteMany` of the query engine leaves the components of the entry behind
    const orphan = await documents.create({
      locale: 'en',
      data: { title: 'Orphan', cover: files['filler.jpg'], seo: { image: files['orphan.jpg'] } },
    });
    await strapi.db.query(ARTICLE_UID).deleteMany({ where: { documentId: orphan.documentId } });
  });

  afterAll(async () => {
    await rq({
      method: 'POST',
      url: '/upload/actions/bulk-delete',
      body: { fileIds: Object.values(files) },
    });

    await strapi.db.query('plugin::i18n.locale').deleteMany({ where: { code: { $ne: 'en' } } });

    await strapi.destroy();
    await builder.cleanup();
  });

  test('returns nothing for an unused file', async () => {
    expect(await findVersions('unused.jpg')).toEqual([]);
  });

  test('returns the draft and published versions referencing the file directly', async () => {
    const versions = await strapi
      .plugin('upload')
      .service('assetReferences')
      .findReferencingVersions([files['gallery.jpg']]);

    expect(versions).toHaveLength(2);
    expect(versions[0].documentId).toEqual(versions[1].documentId);
    expect(versions.every(({ updatedAt }: any) => updatedAt)).toBe(true);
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
  ])('tells the attribute holding %s, from the entry: %s', async (name, path) => {
    const versions = await strapi
      .plugin('upload')
      .service('assetReferences')
      .findReferencingVersions([files[name]]);

    expect(versions.map(({ fields }: any) => fields)).toEqual([
      [{ path, requiredField: true }],
      [{ path, requiredField: true }],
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
    const { joinTable } = strapi.db.metadata.get('plugin::upload.file').attributes.related;
    const references = await strapi.db
      .getConnection(joinTable.name)
      .where(joinTable.joinColumn.name, files['orphan.jpg']);

    expect(references).toHaveLength(1);
    expect(await findVersions('orphan.jpg')).toEqual([]);
  });

  test('returns the versions referencing any of several files', async () => {
    expect(await findVersions('gallery.jpg', 'modified.jpg', 'unused.jpg')).toEqual([
      article({ title: 'Modified', localeHasPublishedVersion: true }),
      ...draftAndPublished({ title: 'Published' }),
    ]);
  });
});
