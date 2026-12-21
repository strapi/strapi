/**
 * A relation, media or component filter that is one operator object applies to the target's id
 * (e.g. `{ tag: { $null: true } }` reads as `{ tag: { id: { $null: true } } }`).
 *
 * The database adds this shortcut for https://github.com/strapi/strapi/issues/12225. It throws when
 * the operator is next to other keys, or when there are several operators.
 */
// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
  type ComponentDefinition,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../../helpers';

let ctx: TestApp;

const TAG_UID: UID.ContentType = 'api::shortcut-tag.shortcut-tag';
const ARTICLE_UID: UID.ContentType = 'api::shortcut-article.shortcut-article';
const SEO_UID: UID.Component = 'default.shortcut-seo';
const LINK_UID: UID.Component = 'default.shortcut-link';
const FILE_UID: UID.ContentType = 'plugin::upload.file';

type Entry = { id: Data.ID; documentId: Data.DocumentID };

const seoComponent: ComponentDefinition = {
  uid: SEO_UID,
  displayName: 'shortcut-seo',
  attributes: {
    metaTitle: { type: 'string' },
  },
};

const linkComponent: ComponentDefinition = {
  uid: LINK_UID,
  displayName: 'shortcut-link',
  attributes: {
    tag: { type: 'relation', relation: 'oneToOne', target: TAG_UID },
  },
};

const tagModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'shortcut-tag',
  pluralName: 'shortcut-tags',
  displayName: 'Shortcut tag',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
  },
};

const articleModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'shortcut-article',
  pluralName: 'shortcut-articles',
  displayName: 'Shortcut article',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    tag: { type: 'relation', relation: 'manyToOne', target: TAG_UID },
    tags: { type: 'relation', relation: 'manyToMany', target: TAG_UID },
    cover: { type: 'media', multiple: false },
    seo: { type: 'component', component: SEO_UID },
    links: { type: 'component', component: LINK_UID, repeatable: true },
  },
};

const createFile = (name: string) =>
  queryDb<Entry>(ctx.server, FILE_UID, 'create', {
    data: {
      name: `${name}.png`,
      hash: `${name}_hash`,
      ext: '.png',
      mime: 'image/png',
      size: 1,
      provider: 'local',
      url: `/uploads/${name}.png`,
      folderPath: '/',
    },
  });

const findTitles = async (filters: unknown) => {
  // The filter shapes are checked by the type tests of `@strapi/types`, not here
  const articles = await documents<Array<{ title: string }>>(ctx.server, ARTICLE_UID, 'findMany', {
    filters,
  });

  return articles.map((article) => article.title).sort();
};

describe('Document Service relation filters with one operator', () => {
  const tags = {} as Record<'t1' | 't2' | 't3', Entry>;
  let file: Entry;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'document-service-relations-filter-operator-shortcut',
      scaffold(app) {
        scaffoldContentType(app, tagModel);
        scaffoldComponent(app, seoComponent);
        scaffoldComponent(app, linkComponent);
        scaffoldContentType(app, articleModel);
      },
    });

    for (const name of ['t1', 't2', 't3'] as const) {
      tags[name] = await documents<Entry>(ctx.server, TAG_UID, 'create', { data: { name } });
    }

    file = await createFile('shortcut-cover');

    await documents(ctx.server, ARTICLE_UID, 'create', {
      data: {
        title: 'a1',
        tag: tags.t1.id,
        tags: [tags.t1.id, tags.t2.id],
        cover: file.id,
        seo: { metaTitle: 'a1' },
        links: [{ tag: tags.t1.id }],
      },
    });

    await documents(ctx.server, ARTICLE_UID, 'create', {
      data: {
        title: 'a2',
        tag: tags.t2.id,
        tags: [tags.t3.id],
        links: [{ tag: tags.t2.id }],
      },
    });

    await documents(ctx.server, ARTICLE_UID, 'create', {
      data: { title: 'a3', seo: { metaTitle: 'a3' } },
    });
  });

  afterAll(stopAllServers);

  test.each([
    ['relation $eq', () => ({ tag: { $eq: tags.t1.id } }), ['a1']],
    ['relation $ne', () => ({ tag: { $ne: tags.t1.id } }), ['a2']],
    ['relation $in', () => ({ tag: { $in: [tags.t1.id, tags.t2.id] } }), ['a1', 'a2']],
    ['relation $null', () => ({ tag: { $null: true } }), ['a3']],
    ['relation $notNull', () => ({ tag: { $notNull: true } }), ['a1', 'a2']],
    ['to-many relation $in', () => ({ tags: { $in: [tags.t3.id] } }), ['a2']],
    ['to-many relation $null', () => ({ tags: { $null: true } }), ['a3']],
    ['media $eq', () => ({ cover: { $eq: file.id } }), ['a1']],
    ['media $null', () => ({ cover: { $null: true } }), ['a2', 'a3']],
    ['media $notNull', () => ({ cover: { $notNull: true } }), ['a1']],
    ['component $null', () => ({ seo: { $null: true } }), ['a2']],
    ['component $notNull', () => ({ seo: { $notNull: true } }), ['a1', 'a3']],
    ['relation in a component $eq', () => ({ links: { tag: { $eq: tags.t2.id } } }), ['a2']],
    ['relation in a component $in', () => ({ links: { tag: { $in: [tags.t1.id] } } }), ['a1']],
  ])('applies %s to the id', async (_name, filters, expected) => {
    expect(await findTitles(filters())).toEqual(expected);
  });

  test('applies the same filter as the id form', async () => {
    expect(await findTitles({ tag: { $in: [tags.t1.id, tags.t2.id] } })).toEqual(
      await findTitles({ tag: { id: { $in: [tags.t1.id, tags.t2.id] } } })
    );
    expect(await findTitles({ cover: { $null: true } })).toEqual(
      await findTitles({ cover: { id: { $null: true } } })
    );
  });

  test('throws for an operator next to attribute keys', async () => {
    await expect(findTitles({ tag: { $in: [tags.t1.id], name: 't1' } })).rejects.toThrow(
      'Operator and non-operator keys cannot be mixed in a relation where clause'
    );
  });

  test('applies a lone $not on a relation to the target filter', async () => {
    // a3 has no tag, so it does not match either
    expect(await findTitles({ tag: { $not: { name: 't1' } } })).toEqual(['a2']);
  });

  test('throws for a group operator next to attribute keys', async () => {
    // Known gap of the types: `$or` and `name` are both part of the target's filter type
    await expect(findTitles({ tag: { $or: [{ name: 't1' }], name: 't2' } })).rejects.toThrow(
      'Operator and non-operator keys cannot be mixed in a relation where clause'
    );
  });

  test('throws for two operators', async () => {
    await expect(findTitles({ tag: { $gt: 1, $lt: 5 } })).rejects.toThrow(
      'Only one operator key is allowed in a relation where clause'
    );
  });
});
