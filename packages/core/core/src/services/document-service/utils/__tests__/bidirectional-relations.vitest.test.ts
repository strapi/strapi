import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { UID } from '@strapi/types';

import { load, sync } from '../bidirectional-relations';
import { createSqliteDatabase, type SqliteDatabase } from './sqlite-database.test.utils';

const ARTICLE_UID: UID.ContentType = 'api::article.article';
const TAG_UID: UID.ContentType = 'api::tag.tag';
const JOIN_TABLE = 'tags_articles_lnk';

// Tag.articles owns the relation; Article.tags is its inverse side
const joinTable = {
  name: JOIN_TABLE,
  joinColumn: { name: 'tag_id' },
  inverseJoinColumn: { name: 'article_id' },
  orderColumnName: 'article_ord',
  inverseOrderColumnName: 'tag_ord',
};

describe('bidirectional-relations', () => {
  let sqlite: SqliteDatabase;

  beforeEach(async () => {
    sqlite = await createSqliteDatabase({
      articles: 'document_id varchar(255), locale varchar(255), published_at bigint',
      tags: 'document_id varchar(255), locale varchar(255), published_at bigint',
      [JOIN_TABLE]: 'tag_id integer, article_id integer, article_ord float, tag_ord float',
    });

    (global as any).strapi = {
      contentTypes: {
        [ARTICLE_UID]: { uid: ARTICLE_UID, options: { draftAndPublish: true } },
        [TAG_UID]: { uid: TAG_UID, options: { draftAndPublish: true } },
      },
      components: {},
      db: sqlite.withOverrides({
        metadata: {
          identifiers: { ID_COLUMN: 'id' },
          get: (uid: string) =>
            uid === TAG_UID
              ? {
                  tableName: 'tags',
                  attributes: {
                    articles: {
                      type: 'relation',
                      relation: 'manyToMany',
                      target: ARTICLE_UID,
                      inversedBy: 'tags',
                      joinTable,
                    },
                  },
                }
              : { tableName: 'articles', attributes: {} },
        },
      }),
    };
  });

  afterEach(async () => {
    await sqlite.destroy();
  });

  it('restores the order of the inverse side after the entry is republished', async () => {
    // published article 1 is the 3rd article of published tag 10
    await sqlite.insertRows('tags', [{ id: 10, document_id: 't', locale: 'en', published_at: 1 }]);
    await sqlite.insertRows(JOIN_TABLE, [
      { tag_id: 10, article_id: 1, article_ord: 3, tag_ord: 1 },
    ]);

    const relations = await load(ARTICLE_UID, {
      oldVersions: [{ id: '1', locale: 'en' }],
      newVersions: [{ id: '2', locale: 'en' }],
    });

    expect(relations).toHaveLength(1);
    expect(relations[0].relations).toEqual([
      { id: 1, tag_id: 10, article_id: 1, article_ord: 3, tag_ord: 1 },
    ]);

    // the publication deletes the old version and links the new one last
    await sqlite.database.execute(`delete from ${JOIN_TABLE}`);
    await sqlite.insertRows(JOIN_TABLE, [
      { tag_id: 10, article_id: 2, article_ord: 99, tag_ord: 1 },
    ]);

    await sync([{ id: '1', locale: 'en' }], [{ id: '2', locale: 'en' }], relations);

    expect(await sqlite.selectRows(JOIN_TABLE)).toEqual([
      { id: 2, tag_id: 10, article_id: 2, article_ord: 3, tag_ord: 1 },
    ]);
  });

  it('maps the related draft ids of a never-published entry to their published versions', async () => {
    // draft tag 11 has a published version 12; draft article 5 has never been published
    await sqlite.insertRows('tags', [
      { id: 11, document_id: 't', locale: 'en', published_at: null },
      { id: 12, document_id: 't', locale: 'en', published_at: 1 },
    ]);
    await sqlite.insertRows(JOIN_TABLE, [
      { tag_id: 11, article_id: 5, article_ord: 2, tag_ord: 1 },
    ]);

    const relations = await load(ARTICLE_UID, {
      oldVersions: [],
      newVersions: [{ id: '5', locale: 'en' }],
    });

    expect(relations).toHaveLength(1);
    expect(relations[0].relations).toEqual([
      { id: 1, tag_id: '12', article_id: 5, article_ord: 2, tag_ord: 1 },
    ]);
  });
});
