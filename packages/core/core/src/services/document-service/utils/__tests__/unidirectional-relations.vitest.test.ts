import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { UID } from '@strapi/types';

import { load, sync } from '../unidirectional-relations';
import { createSqliteDatabase, type SqliteDatabase } from './sqlite-database.test.utils';

const NODE_UID: UID.ContentType = 'api::node.node';
const ARTICLE_UID: UID.ContentType = 'api::article.article';

const nodeJoinTable = {
  name: 'nodes_related_lnk',
  joinColumn: { name: 'node_id' },
  inverseJoinColumn: { name: 'inv_node_id' },
};

const articleJoinTable = {
  name: 'articles_node_lnk',
  joinColumn: { name: 'article_id' },
  inverseJoinColumn: { name: 'inv_node_id' },
};

const nodeAttributes = {
  related: {
    type: 'relation',
    target: NODE_UID,
    joinTable: nodeJoinTable,
    // no inversedBy or mappedBy — unidirectional self-referential
  },
};

const articleAttributes = {
  primaryNode: {
    type: 'relation',
    target: NODE_UID,
    joinTable: articleJoinTable,
  },
};

describe('unidirectional-relations', () => {
  let sqlite: SqliteDatabase;

  const setupStrapi = (withArticles: boolean) => {
    (global as any).strapi = {
      contentTypes: {
        [NODE_UID]: { uid: NODE_UID, options: { draftAndPublish: true } },
        ...(withArticles
          ? { [ARTICLE_UID]: { uid: ARTICLE_UID, options: { draftAndPublish: true } } }
          : {}),
      },
      components: {},
      db: sqlite.withOverrides({
        metadata: {
          identifiers: { ID_COLUMN: 'id' },
          get: (uid: string) => ({
            attributes: uid === NODE_UID ? nodeAttributes : articleAttributes,
          }),
        },
      }),
    };
  };

  beforeEach(async () => {
    sqlite = await createSqliteDatabase({
      nodes_related_lnk: 'node_id integer, inv_node_id integer',
      articles_node_lnk: 'article_id integer, inv_node_id integer',
    });
  });

  afterEach(async () => {
    await sqlite.destroy();
  });

  describe('load', () => {
    it('should exclude self-referential rows where the source is also being republished (handled by selfReferentialRelations)', async () => {
      // Both source and target are the entry being republished
      await sqlite.insertRows('nodes_related_lnk', [{ node_id: 10, inv_node_id: 10 }]);
      setupStrapi(false);

      // oldVersions id=10 is the entry being republished.
      const result = await load(NODE_UID, {
        oldVersions: [{ id: 10, locale: '' }],
        newVersions: [{ id: 20, locale: '' }],
      });

      // No relation is captured: the source of the row is being republished too
      expect(result).toHaveLength(0);
    });

    it('should capture unidirectional relations from other content types targeting uid', async () => {
      // Node's self-referential row is excluded, so the only captured relation is the article's
      await sqlite.insertRows('nodes_related_lnk', [{ node_id: 10, inv_node_id: 10 }]);
      await sqlite.insertRows('articles_node_lnk', [{ article_id: 99, inv_node_id: 10 }]);
      setupStrapi(true);

      const result = await load(NODE_UID, {
        oldVersions: [{ id: 10, locale: '' }],
        newVersions: [{ id: 20, locale: '' }],
      });

      // Only the article→node relation should be captured (not the self-referential one)
      expect(result).toHaveLength(1);
      expect(result[0].joinTable.name).toBe('articles_node_lnk');
      expect(result[0].relations).toEqual([{ id: 1, article_id: 99, inv_node_id: 10 }]);
    });

    it('should capture self-referential rows where the source (parent) is NOT being republished — the bug scenario', async () => {
      // "Home" (node_id=99) has a relation to "Test 3122" (inv_node_id=10).
      // Only "Test 3122" is being republished (oldVersions=[10]). "Home" is not.
      // The row must be captured so we can re-point it to the new published version in sync().
      await sqlite.insertRows('nodes_related_lnk', [
        { node_id: 99, inv_node_id: 10 },
        { node_id: 10, inv_node_id: 10 },
      ]);
      setupStrapi(false);

      const result = await load(NODE_UID, {
        oldVersions: [{ id: 10, locale: '' }],
        newVersions: [{ id: 20, locale: '' }],
      });

      // The row [Home(99) → Test3122(10)] must be captured so sync() can
      // re-point it to [Home(99) → new-Test3122(20)].
      expect(result).toHaveLength(1);
      expect(result[0].relations).toHaveLength(1);
      expect(result[0].relations[0]).toMatchObject({ node_id: 99, inv_node_id: 10 });
    });
  });

  describe('sync', () => {
    it('inserts the loaded relations pointing to the new versions', async () => {
      setupStrapi(true);

      await sync(
        [{ id: 10, locale: 'en' }],
        [{ id: 20, locale: 'en' }],
        [{ joinTable: articleJoinTable, relations: [{ article_id: 99, inv_node_id: 10 }] }]
      );

      expect(await sqlite.selectRows('articles_node_lnk')).toEqual([
        { id: 1, article_id: 99, inv_node_id: 20 },
      ]);
    });
  });
});
