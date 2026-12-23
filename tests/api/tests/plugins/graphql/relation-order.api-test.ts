import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldComponent,
  scaffoldContentType,
  scaffoldDependency,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createClient, setupApp, type Response, type TestApp } from '../../helpers';

const menuItemUID: UID.ContentType = 'api::menuitem.menuitem';

type MenuItem = { name?: string; attributes?: { name?: string } };

let ctx: TestApp;
let graphqlQuery: (body: {
  query: string;
  variables?: Record<string, unknown>;
}) => Promise<{ statusCode: number; body: Response['body'] }>;

describe('GraphQL relation order (issue #26426)', () => {
  const menuItemUids: Data.DocumentID[] = [];

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-relation-order',
      env: { STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE: 'true' },
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          singularName: 'menuitem',
          pluralName: 'menuitems',
          displayName: 'Menu item',
          attributes: {
            name: {
              type: 'string',
            },
          },
        });
        scaffoldComponent(app, {
          uid: 'default.menu-items',
          displayName: 'Menu Items',
          attributes: {
            menuItems: {
              type: 'relation',
              relation: 'oneToMany',
              target: menuItemUID,
            },
          },
        });
        scaffoldContentType(app, {
          kind: 'singleType',
          singularName: 'menu',
          pluralName: 'menus',
          displayName: 'Menu',
          attributes: {
            left: {
              type: 'component',
              component: 'default.menu-items',
              repeatable: false,
            },
          },
        });
      },
      seed: {
        entries: ['First', 'Second', 'Third'].map((name) => ({
          uid: menuItemUID,
          data: { name },
        })),
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
    });

    const client = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
    graphqlQuery = async (body) => {
      const res = await client.post('/graphql', { body });
      return { statusCode: res.status, body: res.body };
    };

    menuItemUids.push(...ctx.seeded.entries.map((entry) => entry.documentId));

    // Deliberate non-creation order: Third, First, Second (refs #26426 admin reordering)
    const updateRes = await graphqlQuery({
      query: /* GraphQL */ `
        mutation updateMenu($data: MenuInput!) {
          updateMenu(data: $data) {
            data {
              documentId
            }
          }
        }
      `,
      variables: {
        data: {
          left: {
            menuItems: [menuItemUids[2], menuItemUids[0], menuItemUids[1]],
          },
        },
      },
    });

    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.body.errors).toBeUndefined();
  });

  afterAll(stopAllServers);

  test('returns component oneToMany relations in connect order', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        {
          menu {
            data {
              attributes {
                left {
                  menuItems {
                    documentId
                    name
                  }
                }
              }
            }
          }
        }
      `,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.errors).toBeUndefined();

    const menuItems: MenuItem[] = res.body.data.menu.data.attributes.left.menuItems;

    const names = menuItems.map((item) => item.name ?? item.attributes?.name);

    expect(names).toEqual(['Third', 'First', 'Second']);
  });

  test('returns oneToMany relations in connect order when sort is explicitly empty', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        {
          menu {
            data {
              attributes {
                left {
                  menuItems(sort: []) {
                    name
                  }
                }
              }
            }
          }
        }
      `,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.errors).toBeUndefined();

    const menuItems: MenuItem[] = res.body.data.menu.data.attributes.left.menuItems;
    const names = menuItems.map((item) => item.name ?? item.attributes?.name);

    expect(names).toEqual(['Third', 'First', 'Second']);
  });

  test('returns oneToMany relations in connect order via _connection', async () => {
    const res = await graphqlQuery({
      query: /* GraphQL */ `
        {
          menu {
            data {
              attributes {
                left {
                  menuItems_connection {
                    nodes {
                      name
                    }
                  }
                }
              }
            }
          }
        }
      `,
    });

    expect(res.statusCode).toBe(200);

    const nodes: MenuItem[] = res.body.data.menu.data.attributes.left.menuItems_connection.nodes;

    const names = nodes.map((item) => item.name ?? item.attributes?.name);

    expect(names).toEqual(['Third', 'First', 'Second']);
  });
});
