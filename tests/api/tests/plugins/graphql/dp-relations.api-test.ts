import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldDependency,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createClient, setupApp, type Response, type TestApp } from '../../helpers';

const articleUID: UID.ContentType = 'api::article.article';
const labelUID: UID.ContentType = 'api::label.label';

type GraphqlEntry = { documentId: Data.DocumentID; attributes: Record<string, unknown> };
type PublishedAtEntry = { attributes: { publishedAt: string | null } };
type GraphqlLabel = {
  attributes: {
    publishedAt: string | null;
    articles_connection: { data: PublishedAtEntry[] };
    one_to_many_articles_connection: { data: PublishedAtEntry[] };
  };
};

let ctx: TestApp;
let graphqlQuery: (body: {
  query: string;
  variables?: Record<string, unknown>;
}) => Promise<{ statusCode: number; body: Response['body'] }>;

const labels = [
  { name: 'label 1', documentId: 'label-1', publishedAt: new Date() },
  { name: 'label 1', documentId: 'label-1', publishedAt: null },
  { name: 'label 2', documentId: 'label-2', publishedAt: new Date() },
  { name: 'label 2', documentId: 'label-2', publishedAt: null },
];

const articles = ({ label: labels }: { label: Array<{ id: Data.ID }> }) => {
  const labelIds = labels.map((label) => label.id);

  return [
    {
      name: 'article 1',
      documentId: 'article-1',
      publishedAt: new Date(),
      labels: labelIds,
      label: labelIds[0],
    },
    {
      name: 'article 1',
      documentId: 'article-1',
      publishedAt: null,
      labels: labelIds,
      label: labelIds[1],
    },
    {
      name: 'article 2',
      documentId: 'article-2',
      publishedAt: new Date(),
      labels: labelIds,
      label: labelIds[0],
    },
    {
      name: 'article 2',
      documentId: 'article-2',
      publishedAt: null,
      labels: labelIds,
      label: labelIds[1],
    },
  ];
};

describe('Test Graphql Relations with Draft and Publish enabled', () => {
  const data: { labels: GraphqlEntry[]; articles: GraphqlEntry[] } = {
    labels: [],
    articles: [],
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-dp-relations',
      env: { STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE: 'true' },
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          singularName: 'article',
          pluralName: 'articles',
          displayName: 'Article',
          draftAndPublish: true,
          attributes: {
            name: {
              type: 'richtext',
            },
            labels: {
              type: 'relation',
              relation: 'manyToMany',
              target: labelUID,
              mappedBy: 'articles',
            },
            label: {
              type: 'relation',
              relation: 'manyToOne',
              target: labelUID,
              inversedBy: 'one_to_many_articles',
            },
          },
        });
        scaffoldComponent(app, {
          uid: 'default.component-with-relation',
          displayName: 'component-with-relation',
          attributes: {
            name: {
              type: 'string',
            },
            articles: {
              type: 'relation',
              relation: 'oneToMany',
              target: articleUID,
            },
          },
        });
        scaffoldContentType(app, {
          singularName: 'label',
          pluralName: 'labels',
          displayName: 'Label',
          draftAndPublish: true,
          attributes: {
            name: {
              type: 'richtext',
            },
            articles: {
              type: 'relation',
              relation: 'manyToMany',
              target: articleUID,
              inversedBy: 'labels',
            },
            one_to_many_articles: {
              type: 'relation',
              relation: 'oneToMany',
              target: articleUID,
              mappedBy: 'label',
            },
            dz: {
              type: 'dynamiczone',
              components: ['default.component-with-relation'],
            },
          },
        });
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });

    const client = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
    graphqlQuery = async (body) => {
      const res = await client.post('/graphql', { body });
      return { statusCode: res.status, body: res.body };
    };

    const createdLabels: Array<{ id: Data.ID }> = [];
    for (const label of labels) {
      createdLabels.push(
        await queryDb<{ id: Data.ID }>(ctx.server, labelUID, 'create', { data: label })
      );
    }
    for (const article of articles({ label: createdLabels })) {
      await queryDb(ctx.server, articleUID, 'create', { data: article });
    }

    // Add dynamic zones to test data
    await documents(ctx.server, labelUID, 'update', {
      documentId: 'label-1',
      data: {
        dz: [
          {
            __component: 'default.component-with-relation',
            articles: ['article-1'],
            name: 'TEST DZ',
          },
        ],
      },
    });
    await documents(ctx.server, labelUID, 'update', {
      documentId: 'label-2',
      data: {
        dz: [
          {
            __component: 'default.component-with-relation',
            articles: ['article-2'],
            name: 'TEST DZ',
          },
        ],
      },
    });
    await documents(ctx.server, labelUID, 'publish', {
      documentId: 'label-1',
    });
    await documents(ctx.server, labelUID, 'publish', {
      documentId: 'label-2',
    });
  });

  afterAll(stopAllServers);

  describe('Test relations features', () => {
    test('List labels', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            labels_connection {
              data {
                documentId
                attributes {
                  name
                  publishedAt
                }
              }
            }
          }
        `,
      });

      const { body } = res;

      expect(res.statusCode).toBe(200);
      expect(body.data.labels_connection.data.length).toBe(2);
      expect(
        body.data.labels_connection.data.every(
          (label: PublishedAtEntry) => label.attributes.publishedAt
        )
      ).toBe(true);

      // assign for later use
      data.labels = data.labels.concat(res.body.data.labels_connection.data);
    });

    test('List preview articles with labels', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            articles_connection(status: DRAFT) {
              data {
                documentId
                attributes {
                  name
                  publishedAt
                  labels {
                    data {
                      documentId
                      attributes {
                        name
                        publishedAt
                      }
                    }
                  }
                }
              }
            }
          }
        `,
      });

      const { body } = res;
      expect(res.statusCode).toBe(200);
      expect(body.data.articles_connection.data.length).toBe(2);
      expect(
        body.data.articles_connection.data.every(
          (article: PublishedAtEntry) => article.attributes.publishedAt
        )
      ).toBe(false);

      // assign for later use
      data.articles = res.body.data.articles_connection.data;
    });

    test('Publish article', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation publishArticle($documentId: ID!, $data: ArticleInput!) {
            updateArticle(documentId: $documentId, data: $data, status: PUBLISHED) {
              data {
                documentId
                attributes {
                  name
                  publishedAt
                }
              }
            }
          }
        `,
        variables: {
          documentId: data.articles[0].documentId,
          data: {},
        },
      });

      const { body } = res;

      expect(res.statusCode).toBe(200);
      expect(body).toMatchObject({
        data: {
          updateArticle: {
            data: {
              documentId: data.articles[0].documentId,
              attributes: {
                name: data.articles[0].attributes.name,
                publishedAt: expect.any(String),
              },
            },
          },
        },
      });
    });

    test('List labels with published articles', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            labels_connection {
              data {
                documentId
                attributes {
                  name
                  dz {
                    ... on ComponentDefaultComponentWithRelation {
                      articles_connection {
                        data {
                          documentId
                          attributes {
                            name
                            publishedAt
                          }
                        }
                      }
                    }
                  }
                  one_to_many_articles_connection {
                    data {
                      documentId
                      attributes {
                        publishedAt
                      }
                    }
                  }
                  articles_connection {
                    data {
                      documentId
                      attributes {
                        name
                        publishedAt
                      }
                    }
                  }
                }
              }
            }
          }
        `,
      });

      const { body } = res;

      expect(res.statusCode).toBe(200);
      // Check the manyToMany response
      expect(body.data.labels_connection.data[0].attributes.articles_connection.data.length).toBe(
        2
      );
      expect(
        body.data.labels_connection.data[0].attributes.articles_connection.data.every(
          (article: PublishedAtEntry) => article.attributes.publishedAt
        )
      ).toBe(true);
      // Check the oneToMany response
      expect(
        body.data.labels_connection.data[0].attributes.one_to_many_articles_connection.data.length
      ).toBe(2);
      expect(
        body.data.labels_connection.data[0].attributes.one_to_many_articles_connection.data.every(
          (article: PublishedAtEntry) => article.attributes.publishedAt
        )
      ).toBe(true);
      // Check dynamic zone with relations
      expect(body.data.labels_connection.data[0].attributes.dz.length).toBe(1);
      expect(
        body.data.labels_connection.data[0].attributes.dz[0].articles_connection.data
      ).not.toHaveLength(0);
      expect(
        body.data.labels_connection.data[0].attributes.dz[0].articles_connection.data.every(
          (article: PublishedAtEntry) => article.attributes.publishedAt
        )
      ).toBe(true);
    });

    test('List labels with draft articles', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            labels_connection(status: DRAFT) {
              data {
                documentId
                publishedAt
                attributes {
                  name
                  dz {
                    ... on ComponentDefaultComponentWithRelation {
                      articles_connection {
                        data {
                          documentId
                          attributes {
                            name
                            publishedAt
                          }
                        }
                      }
                    }
                  }
                  one_to_many_articles_connection {
                    data {
                      documentId
                      attributes {
                        publishedAt
                      }
                    }
                  }
                  articles_connection {
                    data {
                      documentId
                      attributes {
                        name
                        publishedAt
                      }
                    }
                  }
                }
              }
            }
          }
        `,
      });

      const { body } = res;

      expect(res.statusCode).toBe(200);
      // Check the manyToMany response
      expect(body.data.labels_connection.data[0].attributes.articles_connection.data.length).toBe(
        2
      );
      expect(
        body.data.labels_connection.data[0].attributes.articles_connection.data.every(
          (article: PublishedAtEntry) => article.attributes.publishedAt
        )
      ).toBe(false);
      // Check the oneToMany response
      expect(
        body.data.labels_connection.data[0].attributes.one_to_many_articles_connection.data.length
      ).toBe(2);
      expect(
        body.data.labels_connection.data[0].attributes.one_to_many_articles_connection.data.every(
          (article: PublishedAtEntry) => article.attributes.publishedAt
        )
      ).toBe(false);
      // Check dynamic zone with relations
      expect(body.data.labels_connection.data[0].attributes.dz.length).toBe(1);
      expect(
        body.data.labels_connection.data[0].attributes.dz[0].articles_connection.data.every(
          (article: PublishedAtEntry) => article.attributes.publishedAt
        )
      ).toBe(false);
    });

    // Regression test: combined root queries with different status args must not
    // cross-contaminate each other's nested relations. Previously a single
    // `context.rootQueryArgs` was overwritten by the last root field's args, so
    // the draft branch would inherit `PUBLISHED` and yield empty/null relations.
    test('Aliased draft + published root queries keep status isolated per branch', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            draft: labels_connection(status: DRAFT) {
              data {
                documentId
                attributes {
                  publishedAt
                  articles_connection {
                    data {
                      documentId
                      attributes {
                        publishedAt
                      }
                    }
                  }
                  one_to_many_articles_connection {
                    data {
                      documentId
                      attributes {
                        publishedAt
                      }
                    }
                  }
                }
              }
            }
            published: labels_connection(status: PUBLISHED) {
              data {
                documentId
                attributes {
                  publishedAt
                  articles_connection {
                    data {
                      documentId
                      attributes {
                        publishedAt
                      }
                    }
                  }
                  one_to_many_articles_connection {
                    data {
                      documentId
                      attributes {
                        publishedAt
                      }
                    }
                  }
                }
              }
            }
          }
        `,
      });

      const { body } = res;
      expect(res.statusCode).toBe(200);

      const draftLabels: GraphqlLabel[] = body.data.draft.data;
      const publishedLabels: GraphqlLabel[] = body.data.published.data;

      expect(draftLabels.length).toBeGreaterThan(0);
      expect(publishedLabels.length).toBeGreaterThan(0);

      // Parent rows themselves carry the status from their own args, so they
      // remain correct even with the bug — we still assert it as a sanity check.
      expect(draftLabels.every((l) => l.attributes.publishedAt === null)).toBe(true);
      expect(publishedLabels.every((l) => l.attributes.publishedAt !== null)).toBe(true);

      const flatten = (
        labels: GraphqlLabel[],
        key: 'articles_connection' | 'one_to_many_articles_connection'
      ) => labels.flatMap((l) => l.attributes[key].data);

      const draftM2M = flatten(draftLabels, 'articles_connection');
      const draftO2M = flatten(draftLabels, 'one_to_many_articles_connection');
      const publishedM2M = flatten(publishedLabels, 'articles_connection');
      const publishedO2M = flatten(publishedLabels, 'one_to_many_articles_connection');

      // Sanity: relations actually populated, otherwise `every` would pass vacuously.
      expect(draftM2M.length).toBeGreaterThan(0);
      expect(draftO2M.length).toBeGreaterThan(0);
      expect(publishedM2M.length).toBeGreaterThan(0);
      expect(publishedO2M.length).toBeGreaterThan(0);

      // The actual regression assertion: nested relations must not pick up the
      // sibling root's status.
      expect(draftM2M.every((a) => a.attributes.publishedAt === null)).toBe(true);
      expect(draftO2M.every((a) => a.attributes.publishedAt === null)).toBe(true);
      expect(publishedM2M.every((a) => a.attributes.publishedAt !== null)).toBe(true);
      expect(publishedO2M.every((a) => a.attributes.publishedAt !== null)).toBe(true);
    });
  });
});
