import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldComponent,
  scaffoldContentType,
  scaffoldDependency,
  stopAllServers,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { createClient, setupApp, type Client, type TestApp } from '../../helpers';

const RGB_COLOR_UID: UID.Component = 'default.rgb-color';

let ctx: TestApp;
let rq: Client;

const graphqlQuery = (body: { query: string; variables?: Record<string, unknown> }) =>
  rq.post('/graphql', { body });

const COLORS = {
  tomato: { name: 'tomato', red: 255, green: 99, blue: 71 },
  red: { name: 'red', red: 255, green: 0, blue: 0 },
  green: { name: 'green', red: 0, green: 255, blue: 0 },
  blue: { name: 'blue', red: 0, green: 0, blue: 255 },
};

describe('Test Graphql Components API End to End', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-components',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldComponent(app, {
          uid: RGB_COLOR_UID,
          displayName: 'rgbColor',
          attributes: {
            name: {
              type: 'text',
            },
            red: {
              type: 'integer',
            },
            green: {
              type: 'integer',
            },
            blue: {
              type: 'integer',
            },
          },
        });
        scaffoldContentType(app, {
          singularName: 'label',
          pluralName: 'labels',
          displayName: 'Label',
          attributes: {
            name: {
              type: 'richtext',
            },
            color: {
              type: 'component',
              component: RGB_COLOR_UID,
              repeatable: false,
            },
            colors: {
              type: 'component',
              component: RGB_COLOR_UID,
              repeatable: true,
            },
          },
        });
      },
      seed: { apiTokens: [{ name: 'full', type: 'full-access' }] },
      env: { STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE: 'true' },
    });

    rq = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
  });

  afterAll(stopAllServers);

  describe('Test components features', () => {
    const labelsPayload = [
      {
        name: 'label 3, repeatable and non-repeatable',
        color: COLORS.tomato,
        colors: [COLORS.red, COLORS.green, COLORS.blue],
      },
    ];

    test.each(labelsPayload)('Create entity with components %o', async (label) => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation createLabel($data: LabelInput!) {
            createLabel(data: $data) {
              data {
                attributes {
                  name
                  color {
                    name
                    red
                    green
                    blue
                  }
                  colors {
                    name
                    red
                    green
                    blue
                  }
                }
              }
            }
          }
        `,
        variables: {
          data: label,
        },
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: {
          createLabel: {
            data: {
              attributes: label,
            },
          },
        },
      });
    });

    test('List entity with components', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            labels_connection {
              data {
                id
                attributes {
                  name
                  color {
                    name
                    red
                    green
                    blue
                  }
                  colors {
                    name
                    red
                    green
                    blue
                  }
                }
              }
            }
          }
        `,
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body).toMatchObject({
        data: {
          labels_connection: {
            data: expect.arrayContaining(
              labelsPayload.map((label) => ({ id: expect.any(String), attributes: label }))
            ),
          },
        },
      });
    });

    test('Entity with repeatable component filters', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          {
            labels_connection {
              data {
                attributes {
                  colors(filters: { red: { eq: ${COLORS.red.red} } }) {
                    name
                    red
                    green
                    blue
                  }
                }
              }
            }
          }
        `,
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body).toStrictEqual({
        data: {
          labels_connection: {
            data: [{ attributes: { colors: [COLORS.red] } }],
          },
        },
      });
    });
  });
});
