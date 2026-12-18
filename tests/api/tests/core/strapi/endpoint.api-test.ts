import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { createContentAPIClient, setupApp, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

const ARTICLE_UID: UID.ContentType = 'api::article.article';
const TAG_UID: UID.ContentType = 'api::tag.tag';
const CATEGORY_UID: UID.ContentType = 'api::category.category';
const REFERENCE_UID: UID.ContentType = 'api::reference.reference';

const form: Record<
  'article' | 'tag' | 'category' | 'reference' | 'product',
  ContentTypeDefinition
> = {
  article: {
    attributes: {
      title: {
        type: 'string',
      },
      date: {
        type: 'date',
      },
      jsonField: {
        type: 'json',
      },
      content: {
        type: 'richtext',
      },
      author: {
        type: 'relation',
        relation: 'manyToOne',
        target: 'plugin::users-permissions.user',
      },
      tags: {
        type: 'relation',
        relation: 'manyToMany',
        target: TAG_UID,
        mappedBy: 'articles',
      },
      category: {
        type: 'relation',
        relation: 'manyToOne',
        target: CATEGORY_UID,
        inversedBy: 'articles',
      },
      reference: {
        type: 'relation',
        relation: 'oneToOne',
        target: REFERENCE_UID,
        mappedBy: 'article',
      },
    },
    displayName: 'Article',
    singularName: 'article',
    pluralName: 'articles',
  },
  tag: {
    attributes: {
      name: {
        type: 'string',
      },
      articles: {
        type: 'relation',
        relation: 'manyToMany',
        target: ARTICLE_UID,
        inversedBy: 'tags',
      },
    },
    displayName: 'Tag',
    singularName: 'tag',
    pluralName: 'tags',
  },
  category: {
    attributes: {
      name: {
        type: 'string',
      },
      articles: {
        type: 'relation',
        relation: 'oneToMany',
        target: ARTICLE_UID,
        mappedBy: 'category',
      },
    },
    displayName: 'Category',
    singularName: 'category',
    pluralName: 'categories',
  },
  reference: {
    attributes: {
      name: {
        type: 'string',
      },
      article: {
        type: 'relation',
        relation: 'oneToOne',
        target: ARTICLE_UID,
        inversedBy: 'reference',
      },
      tag: {
        type: 'relation',
        relation: 'oneToOne',
        target: TAG_UID,
      },
    },
    displayName: 'Reference',
    singularName: 'reference',
    pluralName: 'references',
    collectionName: 'refs',
  },
  product: {
    attributes: {
      name: {
        type: 'string',
      },
      description: {
        type: 'richtext',
      },
      published: {
        type: 'boolean',
      },
    },
    displayName: 'Product',
    singularName: 'product',
    pluralName: 'products',
  },
};

type Entry = Record<string, any>;

const cleanDate = (entry: Entry) => {
  delete entry.updatedAt;
  delete entry.createdAt;
};

let ctx: TestApp;
let data: Record<string, Entry[]>;
let rq: Rq;

const cleanupModels = async (uids: UID.ContentType[]) => {
  for (const uid of uids) {
    await queryDb(ctx.server, uid, 'deleteMany', {});
  }
};

describe('Create Strapi API End to End', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'endpoint',
      scaffold(app) {
        for (const contentType of [
          form.article,
          form.tag,
          form.category,
          form.reference,
          form.product,
        ]) {
          scaffoldContentType(app, contentType);
        }
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });
    rq = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));
  });

  afterAll(stopAllServers);

  describe('Test manyToMany relation (article - tag) with Content Manager', () => {
    beforeAll(async () => {
      data = {
        articles: [],
        tags: [],
      };
    });

    test('Create tag1', async () => {
      const { body } = await rq({
        url: '/tags',
        method: 'POST',
        body: {
          data: {
            name: 'tag1',
          },
        },
      });

      data.tags.push(body.data);

      expect(body.data.documentId).toBeDefined();
      expect(body.data.name).toBe('tag1');
    });

    test('Create tag2', async () => {
      const { body } = await rq({
        url: '/tags',
        method: 'POST',
        body: {
          data: {
            name: 'tag2',
          },
        },
      });

      data.tags.push(body.data);

      expect(body.data.documentId).toBeDefined();
      expect(body.data.name).toBe('tag2');
    });

    test('Create tag3', async () => {
      const { body } = await rq({
        url: '/tags',
        method: 'POST',
        body: {
          data: {
            name: 'tag3',
          },
        },
      });

      data.tags.push(body.data);

      expect(body.data.documentId).toBeDefined();
      expect(body.data.name).toBe('tag3');
    });

    test('Create article1 without relation', async () => {
      const entry = {
        title: 'Article 1',
        content: 'My super content 1',
      };

      const { body } = await rq({
        url: '/articles',
        method: 'POST',
        body: {
          data: entry,
        },
      });

      data.articles.push(body.data);

      expect(body.data.documentId).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
    });

    test('Create article2 with tag1', async () => {
      const entry = {
        title: 'Article 2',
        content: 'Content 2',
        tags: [data.tags[0].documentId],
      };

      const { body } = await rq({
        url: '/articles',
        method: 'POST',
        body: {
          data: entry,
        },
        qs: {
          populate: ['tags'],
        },
      });

      data.articles.push(body.data);

      expect(body.data.documentId).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
      expect(Array.isArray(body.data.tags)).toBeTruthy();
      expect(body.data.tags.length).toBe(1);
      expect(body.data.tags[0].documentId).toBe(data.tags[0].documentId);
    });

    test('Create article with non existent tag', async () => {
      const entry = {
        title: 'Article 3',
        content: 'Content 3',
        tags: [1000],
      };

      const res = await rq({
        url: '/articles',
        method: 'POST',
        body: {
          data: entry,
        },
        qs: {
          populate: ['tags'],
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toContain(
        `1 relation(s) of type api::tag.tag associated with this entity do not exist`
      );
    });

    test('Update article1 add tag2', async () => {
      const { id: _id, documentId, ...attributes } = data.articles[0];
      const entry: Entry = { ...attributes, tags: [data.tags[1].documentId] };

      cleanDate(entry);

      const { body } = await rq({
        url: `/articles/${documentId}`,
        method: 'PUT',
        body: {
          data: entry,
        },
        qs: {
          populate: ['tags'],
        },
      });

      data.articles[0] = body.data;

      expect(body.data.documentId).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
      expect(Array.isArray(body.data.tags)).toBeTruthy();
      expect(body.data.tags.length).toBe(1);
      expect(body.data.tags[0].documentId).toBe(data.tags[1].documentId);
    });

    test('Update article1 add tag1 and tag3', async () => {
      const { id: _id, documentId, ...attributes } = data.articles[0];
      const entry: Entry = { ...attributes };
      entry.tags = data.tags.map((t) => t.documentId);

      cleanDate(entry);

      const { body } = await rq({
        url: `/articles/${documentId}`,
        method: 'PUT',
        body: {
          data: entry,
        },
        qs: {
          populate: ['tags'],
        },
      });

      data.articles[0] = body.data;

      expect(body.data.documentId).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
      expect(Array.isArray(body.data.tags)).toBeTruthy();
      expect(body.data.tags.length).toBe(3);
    });

    test('Error when updating article1 with some non existent tags', async () => {
      const { id: _id, documentId, ...entry } = data.articles[0];
      entry.tags = [1000, 1001, 1002, ...data.tags.slice(-1).map((t) => t.documentId)];

      cleanDate(entry);

      const res = await rq({
        url: `/articles/${documentId}`,
        method: 'PUT',
        body: {
          data: entry,
        },
        qs: {
          populate: ['tags'],
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toContain(
        `3 relation(s) of type api::tag.tag associated with this entity do not exist`
      );
    });

    test('Update article1 remove one tag', async () => {
      const { id: _id, documentId, ...entry } = data.articles[0];

      entry.tags = entry.tags.slice(1).map((t: Entry) => t.documentId);

      cleanDate(entry);

      const { body } = await rq({
        url: `/articles/${documentId}`,
        method: 'PUT',
        body: {
          data: entry,
        },
        qs: {
          populate: ['tags'],
        },
      });

      data.articles[0] = body.data;

      expect(body.data.documentId).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
      expect(Array.isArray(body.data.tags)).toBeTruthy();
      expect(body.data.tags.length).toBe(2);
    });

    test('Update article1 remove all tag', async () => {
      const { id: _id, documentId, ...attributes } = data.articles[0];
      const entry: Entry = { ...attributes, tags: [] };

      cleanDate(entry);

      const { body } = await rq({
        url: `/articles/${documentId}`,
        method: 'PUT',
        body: {
          data: entry,
        },
        qs: {
          populate: ['tags'],
        },
      });

      data.articles[0] = body.data;

      expect(body.data.documentId).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
      expect(Array.isArray(body.data.tags)).toBeTruthy();
      expect(body.data.tags.length).toBe(0);
    });
  });

  describe('Test oneToMany - manyToOne relation (article - category) with Content Manager', () => {
    beforeAll(() => {
      data = {
        articles: [],
        categories: [],
      };
    });

    afterAll(async () => {
      await cleanupModels([ARTICLE_UID, CATEGORY_UID]);
    });

    test('Create cat1', async () => {
      const { body } = await rq({
        url: '/categories',
        method: 'POST',
        body: {
          data: {
            name: 'cat1',
          },
        },
        qs: {
          populate: ['articles'],
        },
      });

      data.categories.push(body.data);

      expect(body.data.documentId).toBeDefined();
      expect(body.data.name).toBe('cat1');
    });

    test('Create cat2', async () => {
      const { body } = await rq({
        url: '/categories',
        method: 'POST',
        body: {
          data: {
            name: 'cat2',
          },
        },
        qs: {
          populate: ['articles'],
        },
      });

      data.categories.push(body.data);

      expect(body.data.documentId).toBeDefined();
      expect(body.data.name).toBe('cat2');
    });

    test('Create article1 with cat1', async () => {
      const entry = {
        title: 'Article 1',
        content: 'Content 1',
        category: data.categories[0].documentId,
      };

      const { body } = await rq({
        url: '/articles',
        method: 'POST',
        body: {
          data: entry,
        },
        qs: {
          populate: ['category'],
        },
      });

      data.articles.push(body.data);

      expect(body.data.documentId).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
      expect(body.data.category.name).toBe(data.categories[0].name);
    });

    test('Update article1 with cat2', async () => {
      const { id: _id, documentId, ...attributes } = data.articles[0];
      const entry: Entry = { ...attributes, category: data.categories[1].documentId };

      cleanDate(entry);

      const { body } = await rq({
        url: `/articles/${documentId}`,
        method: 'PUT',
        body: {
          data: entry,
        },
        qs: {
          populate: ['category'],
        },
      });

      data.articles[0] = body.data;

      expect(body.data.documentId).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
      expect(body.data.category.name).toBe(data.categories[1].name);
    });

    test('Create article2', async () => {
      const entry = {
        title: 'Article 2',
        content: 'Content 2',
      };

      const { body } = await rq({
        url: '/articles',
        method: 'POST',
        body: {
          data: entry,
        },
      });

      data.articles.push(body.data);

      expect(body.data.documentId).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
    });

    test('Update article2 with cat2', async () => {
      const { id: _id, documentId, ...attributes } = data.articles[1];

      const entry: Entry = { ...attributes, category: data.categories[1].documentId };

      cleanDate(entry);

      const { body } = await rq({
        url: `/articles/${documentId}`,
        method: 'PUT',
        body: {
          data: entry,
        },
        qs: {
          populate: ['category'],
        },
      });

      data.articles[1] = body.data;

      expect(body.data.documentId).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
      expect(body.data.category.name).toBe(data.categories[1].name);
    });

    test('Update cat1 with article1', async () => {
      const { id: _id, documentId, ...entry } = data.categories[0];

      entry.articles = data.categories[0].articles
        .map((a: Entry) => a.documentId)
        .concat(data.articles[0].documentId);

      cleanDate(entry);

      const { body } = await rq({
        url: `/categories/${documentId}`,
        method: 'PUT',
        body: {
          data: entry,
        },
        qs: {
          populate: ['articles'],
        },
      });

      data.categories[0] = body.data;

      expect(body.data.documentId).toBeDefined();
      expect(Array.isArray(body.data.articles)).toBeTruthy();
      expect(body.data.articles.length).toBe(1);
      expect(body.data.name).toBe(entry.name);
    });

    test('Create cat3 with article1', async () => {
      const entry = {
        name: 'cat3',
        articles: [data.articles[0].documentId],
      };

      const { body } = await rq({
        url: '/categories',
        method: 'POST',
        body: {
          data: entry,
        },
        qs: {
          populate: ['articles'],
        },
      });

      data.categories.push(body.data);

      expect(body.data.documentId).toBeDefined();
      expect(Array.isArray(body.data.articles)).toBeTruthy();
      expect(body.data.articles.length).toBe(1);
      expect(body.data.name).toBe(entry.name);
    });

    test('Get article1 with cat3', async () => {
      const { body } = await rq({
        url: `/articles/${data.articles[0].documentId}`,
        method: 'GET',
        qs: {
          populate: ['category'],
        },
      });

      expect(body.data.documentId).toBeDefined();
      expect(body.data.category.documentId).toBe(data.categories[2].documentId);
    });

    test('Get article2 with cat2', async () => {
      const { body } = await rq({
        url: `/articles/${data.articles[1].documentId}`,
        method: 'GET',
        qs: {
          populate: ['category'],
        },
      });

      expect(body.data.documentId).toBeDefined();
      expect(body.data.category.documentId).toBe(data.categories[1].documentId);
    });

    test('Get cat1 without relations', async () => {
      const { body } = await rq({
        url: `/categories/${data.categories[0].documentId}`,
        method: 'GET',
        qs: {
          populate: ['articles'],
        },
      });

      expect(body.data.documentId).toBeDefined();
      expect(body.data.articles.length).toBe(0);
    });

    test('Get cat2 with article2', async () => {
      const { body } = await rq({
        url: `/categories/${data.categories[1].documentId}`,
        method: 'GET',
        qs: {
          populate: ['articles'],
        },
      });

      expect(body.data.documentId).toBeDefined();
      expect(body.data.articles.length).toBe(1);
      expect(body.data.articles[0].documentId).toBe(data.articles[1].documentId);
    });

    test('Get cat3 with article1', async () => {
      const { body } = await rq({
        url: `/categories/${data.categories[2].documentId}`,
        method: 'GET',
        qs: {
          populate: ['articles'],
        },
      });

      expect(body.data.documentId).toBeDefined();
      expect(body.data.articles.length).toBe(1);
      expect(body.data.articles[0].documentId).toBe(data.articles[0].documentId);
    });
  });

  describe('Test oneToOne relation (article - reference) with Content Manager', () => {
    beforeAll(() => {
      data = {
        articles: [],
        references: [],
      };
    });

    afterAll(async () => {
      await cleanupModels([ARTICLE_UID, REFERENCE_UID]);
    });

    test('Create ref1', async () => {
      const { body } = await rq({
        url: '/references',
        method: 'POST',
        body: {
          data: {
            name: 'ref1',
          },
        },
      });

      data.references.push(body.data);

      expect(body.data.documentId).toBeDefined();
      expect(body.data.name).toBe('ref1');
    });

    test('Create article1', async () => {
      const entry = {
        title: 'Article 1',
        content: 'Content 1',
      };

      const { body } = await rq({
        url: '/articles',
        method: 'POST',
        body: {
          data: entry,
        },
      });

      data.articles.push(body.data);

      expect(body.data.id).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
    });

    test('Update article1 with ref1', async () => {
      const { id: _id, documentId, ...attributes } = data.articles[0];
      const entry: Entry = { ...attributes, reference: data.references[0].documentId };

      cleanDate(entry);

      const { body } = await rq({
        url: `/articles/${documentId}`,
        method: 'PUT',
        body: {
          data: entry,
        },
        qs: {
          populate: ['reference'],
        },
      });

      data.articles[0] = body.data;

      expect(body.data.documentId).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
      expect(body.data.reference.documentId).toBe(entry.reference);
    });

    test('Create article2 with ref1', async () => {
      const entry = {
        title: 'Article 2',
        content: 'Content 2',
        reference: data.references[0].documentId,
      };

      const { body } = await rq({
        url: '/articles',
        method: 'POST',
        body: {
          data: entry,
        },
        qs: {
          populate: ['reference'],
        },
      });

      data.articles.push(body.data);

      expect(body.data.documentId).toBeDefined();
      expect(body.data.title).toBe(entry.title);
      expect(body.data.content).toBe(entry.content);
      expect(body.data.reference.documentId).toBe(entry.reference);
    });
  });

  describe('Test oneWay relation (reference - tag) with Content Manager', () => {
    beforeAll(() => {
      data = {
        tags: [],
        references: [],
      };
    });

    afterAll(async () => {
      await cleanupModels([REFERENCE_UID, TAG_UID]);
    });

    test('Attach Tag to a Reference', async () => {
      const {
        body: { data: createdTag },
      } = await rq({
        url: '/tags',
        method: 'POST',
        body: {
          data: {
            name: 'tag111',
          },
        },
      });

      data.tags.push(createdTag);

      const {
        body: { data: createdReference },
      } = await rq({
        url: '/references',
        method: 'POST',
        body: {
          data: {
            name: 'cat111',
            tag: createdTag.documentId,
          },
        },
        qs: {
          populate: ['tag'],
        },
      });

      data.references.push(createdReference);
      expect(createdReference.tag.documentId).toBe(createdTag.documentId);
    });

    test('Detach Tag from a Reference', async () => {
      const {
        body: { data: createdTag },
      } = await rq({
        url: '/tags',
        method: 'POST',
        body: {
          data: {
            name: 'tag111',
          },
        },
      });

      data.tags.push(createdTag);

      const {
        body: { data: createdReference },
      } = await rq({
        url: '/references',
        method: 'POST',
        body: {
          data: {
            name: 'cat111',
            tag: createdTag.documentId,
          },
        },
        qs: {
          populate: ['tag'],
        },
      });

      data.references.push(createdReference);

      expect(createdReference.tag.documentId).toBe(createdTag.documentId);

      const {
        body: { data: updatedReference },
      } = await rq({
        url: `/references/${createdReference.documentId}`,
        method: 'PUT',
        body: {
          data: {
            tag: null,
          },
        },
        qs: {
          populate: ['tag'],
        },
      });

      expect(updatedReference.tag).toBe(null);
    });

    test('Delete Tag so the relation in the Reference side should be removed', async () => {
      const {
        body: { data: createdTag },
      } = await rq({
        url: '/tags',
        method: 'POST',
        body: {
          data: {
            name: 'tag111',
          },
        },
      });

      data.tags.push(createdTag);

      const {
        body: { data: createdReference },
      } = await rq({
        url: '/references',
        method: 'POST',
        body: {
          data: {
            name: 'cat111',
            tag: createdTag.documentId,
          },
        },
        qs: {
          populate: ['tag'],
        },
      });

      data.references.push(createdReference);

      expect(createdReference.tag.documentId).toBe(createdTag.documentId);

      const deleteRes = await rq({
        url: `/tags/${createdTag.documentId}`,
        method: 'DELETE',
      });

      expect(deleteRes.statusCode).toBe(204);

      const {
        body: { data: foundReference },
      } = await rq({
        url: `/references/${createdReference.documentId}`,
        method: 'GET',
        qs: {
          populate: ['tag'],
        },
      });

      expect(foundReference.tag).toBe(null);
    });
  });
});
