// The Entity Service is what this file tests: it calls `loadPages` in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../helpers';

const TAG_UID: UID.ContentType = 'api::lp-tag.lp-tag';
const ARTICLE_UID: UID.ContentType = 'api::lp-article.lp-article';

const SCRIPT = 'entity-service-load-pages';

const TAG_COUNT = 25;

const tagModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'lp-tag',
  singularName: 'lp-tag',
  pluralName: 'lp-tags',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
  },
};

const articleModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'lp-article',
  singularName: 'lp-article',
  pluralName: 'lp-articles',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    tags: { type: 'relation', relation: 'manyToMany', target: TAG_UID },
  },
};

interface Page {
  results: Array<{ name: string }>;
  pagination: Record<string, number>;
}

const tagName = (index: number) => `tag-${String(index).padStart(2, '0')}`;
const tagNames = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, offset) => tagName(from + offset));

let ctx: TestApp;
let article: { id: Data.ID };

// Without a sort, related entries keep their connect order: tag-00 to tag-24
const loadTags = async (pagination?: Record<string, number>, params: object = {}) => {
  const page = await runInServer<Page>(ctx.server, SCRIPT, 'loadPages', {
    entity: article,
    field: 'tags',
    params,
    pagination,
  });

  return {
    names: page.results.map((tag) => tag.name),
    pagination: page.pagination,
  };
};

describe('Entity service loadPages', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'entity-service-load-pages',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/entity-service-load-pages.js'));
        scaffoldContentType(app, tagModel);
        scaffoldContentType(app, articleModel);
      },
    });

    const tagIds: Data.DocumentID[] = [];
    for (let index = 0; index < TAG_COUNT; index += 1) {
      const tag = await documents<{ documentId: Data.DocumentID }>(ctx.server, TAG_UID, 'create', {
        data: { name: tagName(index) },
      });
      tagIds.push(tag.documentId);
    }

    const created = await documents<{ id: Data.ID }>(ctx.server, ARTICLE_UID, 'create', {
      data: { title: 'article', tags: tagIds },
    });

    article = { id: created.id };
  });

  afterAll(stopAllServers);

  describe('offset notation', () => {
    test('returns the entries from start, up to limit', async () => {
      const { names, pagination } = await loadTags({ start: 20, limit: 5 });

      expect(names).toEqual(tagNames(20, 25));
      expect(pagination).toEqual({ start: 20, limit: 5, total: TAG_COUNT });
    });

    test('starts at start when start is between page boundaries', async () => {
      const { names, pagination } = await loadTags({ start: 3, limit: 4 });

      expect(names).toEqual(tagNames(3, 7));
      expect(pagination).toEqual({ start: 3, limit: 4, total: TAG_COUNT });
    });

    test('defaults limit to 10 when only start is given', async () => {
      const { names, pagination } = await loadTags({ start: 12 });

      expect(names).toEqual(tagNames(12, 22));
      expect(pagination).toEqual({ start: 12, limit: 10, total: TAG_COUNT });
    });

    test('defaults start to 0 when only limit is given', async () => {
      const { names, pagination } = await loadTags({ limit: 3 });

      expect(names).toEqual(tagNames(0, 3));
      expect(pagination).toEqual({ start: 0, limit: 3, total: TAG_COUNT });
    });

    test('applies the sort before start and limit', async () => {
      const { names, pagination } = await loadTags({ start: 2, limit: 3 }, { sort: 'name:desc' });

      expect(names).toEqual(['tag-22', 'tag-21', 'tag-20']);
      expect(pagination).toEqual({ start: 2, limit: 3, total: TAG_COUNT });
    });

    test('a limit of -1 returns every entry from start', async () => {
      const { names, pagination } = await loadTags({ start: 18, limit: -1 });

      expect(names).toEqual(tagNames(18, 25));
      expect(pagination).toEqual({ start: 18, limit: -1, total: TAG_COUNT });
    });

    test('a limit of -1 replaces a limit from params', async () => {
      const { names, pagination } = await loadTags({ start: 18, limit: -1 }, { limit: 2 });

      expect(names).toEqual(tagNames(18, 25));
      expect(pagination).toEqual({ start: 18, limit: -1, total: TAG_COUNT });
    });
  });

  describe('page notation', () => {
    test('returns the requested page', async () => {
      const { names, pagination } = await loadTags({ page: 3, pageSize: 5 });

      expect(names).toEqual(tagNames(10, 15));
      expect(pagination).toEqual({ page: 3, pageSize: 5, pageCount: 5, total: TAG_COUNT });
    });

    test('applies the sort before the page', async () => {
      const { names, pagination } = await loadTags({ page: 2, pageSize: 3 }, { sort: 'name:desc' });

      expect(names).toEqual(['tag-21', 'tag-20', 'tag-19']);
      expect(pagination).toEqual({ page: 2, pageSize: 3, pageCount: 9, total: TAG_COUNT });
    });

    test('returns the first 10 entries without pagination', async () => {
      const { names, pagination } = await loadTags();

      expect(names).toEqual(tagNames(0, 10));
      expect(pagination).toEqual({ page: 1, pageSize: 10, pageCount: 3, total: TAG_COUNT });
    });
  });
});
