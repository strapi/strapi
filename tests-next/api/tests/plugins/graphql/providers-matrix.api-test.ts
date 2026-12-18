import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  scaffoldDependency,
  scaffoldGraphQL,
  stopAllServers,
  type GraphQLProviderName,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import {
  createAdminClient,
  createClient,
  request,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../helpers';

const ARTICLE_UID: UID.ContentType = 'api::article.article';

type RolePermissions = Record<
  string,
  { controllers: Record<string, Record<string, { enabled: boolean; policy: string }>> }
>;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const grantPublicActions = async (adminClient: Client, actions: string[]) => {
  const rolesRes = await adminClient.get('/users-permissions/roles');
  expect(rolesRes.status).toBe(200);
  const publicRole = rolesRes.body.roles.find(
    (role: { id: Data.ID; type: string }) => role.type === 'public'
  );
  expect(publicRole).toBeDefined();

  const roleRes = await adminClient.get(`/users-permissions/roles/${publicRole.id}`);
  expect(roleRes.status).toBe(200);
  const permissions: RolePermissions = clone(roleRes.body.role.permissions);

  for (const action of actions) {
    const [type, controller, name] = action.split('.');
    permissions[type] = permissions[type] || { controllers: {} };
    permissions[type].controllers = permissions[type].controllers || {};
    permissions[type].controllers[controller] = permissions[type].controllers[controller] || {};
    permissions[type].controllers[controller][name] = { enabled: true, policy: '' };
  }

  const updateRes = await adminClient.put(`/users-permissions/roles/${publicRole.id}`, {
    body: { permissions },
  });
  expect(updateRes.status).toBe(200);
};

const PROVIDERS: readonly GraphQLProviderName[] = ['yoga', 'apollo'];

describe.each(PROVIDERS)('GraphQL provider matrix (%s)', (provider) => {
  let ctx: TestApp;
  let publicClient: Client;

  const graphql = (query: string, variables?: Record<string, unknown>) =>
    publicClient.post('/graphql', { body: { query, variables } });

  beforeAll(async () => {
    ctx = await setupApp({
      name: `graphql-provider-matrix-${provider}`,
      scaffold(app) {
        scaffoldGraphQL(app, {
          provider,
          config: {
            depthLimit: 4,
            landingPage: true,
          },
        });
        scaffoldContentType(app, {
          singularName: 'article',
          pluralName: 'articles',
          displayName: 'Article',
          attributes: {
            title: { type: 'string' },
            parent: {
              type: 'relation',
              relation: 'manyToOne',
              target: ARTICLE_UID,
            },
          },
        });
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
      },
    });

    publicClient = createClient(ctx.server);
    const adminClient = await createAdminClient(ctx.server, SUPER_ADMIN);
    await grantPublicActions(adminClient, [
      'api::article.article.find',
      'api::article.article.create',
    ]);
  });

  afterAll(stopAllServers);

  test('executes queries and mutations with public permissions', async () => {
    const title = `Hello from ${provider}`;

    const createRes = await graphql(
      /* GraphQL */ `
        mutation CreateArticle($data: ArticleInput!) {
          createArticle(data: $data) {
            documentId
            title
          }
        }
      `,
      { data: { title } }
    );

    expect(createRes.status).toBe(200);
    expect(createRes.body.errors).toBeUndefined();
    expect(createRes.body.data.createArticle).toMatchObject({
      documentId: expect.any(String),
      title,
    });

    const listRes = await graphql(/* GraphQL */ `
      query ListArticles {
        articles {
          documentId
          title
        }
      }
    `);

    expect(listRes.status).toBe(200);
    expect(listRes.body.errors).toBeUndefined();
    expect(listRes.body.data.articles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          documentId: createRes.body.data.createArticle.documentId,
          title,
        }),
      ])
    );
  });

  test('returns sanitized formatError output for forbidden mutations', async () => {
    const res = await graphql(/* GraphQL */ `
      mutation ForbiddenDelete {
        deleteArticle(documentId: "nonexistent") {
          documentId
        }
      }
    `);

    expect(res.status).toBe(200);
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: 'Forbidden access',
          extensions: expect.objectContaining({
            code: 'FORBIDDEN',
            error: expect.objectContaining({
              name: 'ForbiddenError',
              message: 'Forbidden access',
            }),
          }),
        }),
      ])
    );
  });

  test('enforces configured depthLimit validation rule', async () => {
    const res = await graphql(/* GraphQL */ `
      query TooDeep {
        articles {
          parent {
            parent {
              parent {
                parent {
                  parent {
                    title
                  }
                }
              }
            }
          }
        }
      }
    `);

    expect([200, 400]).toContain(res.status);
    expect(res.body.errors).toBeDefined();
    expect(res.body.errors[0].message).toMatch(/exceeds maximum operation depth/i);
  });

  test('executes users-permissions login mutation via transitional koaContext', async () => {
    const username = `user_${provider}`;
    const email = `user_${provider}@strapi.io`;
    const password = 'Password1234!';

    const registerRes = await graphql(
      /* GraphQL */ `
        mutation Register($input: UsersPermissionsRegisterInput!) {
          register(input: $input) {
            jwt
            user {
              id
              email
            }
          }
        }
      `,
      { input: { username, email, password } }
    );

    expect(registerRes.status).toBe(200);
    expect(registerRes.body.errors).toBeUndefined();
    expect(registerRes.body.data.register.jwt).toEqual(expect.any(String));

    const loginRes = await graphql(
      /* GraphQL */ `
        mutation Login($input: UsersPermissionsLoginInput!) {
          login(input: $input) {
            jwt
            user {
              id
              email
            }
          }
        }
      `,
      { input: { identifier: username, password } }
    );

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.errors).toBeUndefined();
    expect(loginRes.body.data.login).toMatchObject({
      jwt: expect.any(String),
      user: {
        id: expect.any(String),
        email,
      },
    });
  });

  test('serves playground HTML and CSP directives according to provider capabilities', async () => {
    const res = await request(ctx.server, '/graphql', {
      headers: { accept: 'text/html' },
    });

    const contentType = res.headers.get('content-type') ?? '';
    const csp = res.headers.get('content-security-policy') ?? '';

    if (provider === 'yoga') {
      expect(res.status).toBe(200);
      expect(contentType).toContain('text/html');
      expect(res.body).toContain('GraphiQL');
      expect(csp).toContain('https://unpkg.com');
    } else {
      expect(res.status).toBe(200);
      expect(contentType).toContain('text/html');
      expect(res.body).toContain('<title>Apollo Server</title>');
      expect(csp).toContain('https://sandbox.embed.apollographql.com');
      expect(csp).toContain('https://apollo-server-landing-page.cdn.apollographql.com');
      expect(csp).not.toContain("'apollo-server-landing-page.cdn.apollographql.com'");
    }
  });

  test('returns a GraphQL errors array for malformed GraphQL syntax', async () => {
    const res = await graphql('{ articles {');

    expect([200, 400]).toContain(res.status);
    expect(res.status).not.toBe(500);
    expect(Array.isArray(res.body.errors)).toBe(true);
    expect(res.body.errors.length).toBeGreaterThan(0);
    expect(res.body.errors[0].message).toEqual(expect.any(String));
  });
});

describe('GraphQL zero-config default provider', () => {
  let ctx: TestApp;
  let publicClient: Client;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-default-provider',
      scaffold(app) {
        // Install only @strapi/plugin-graphql with no provider config at all
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          singularName: 'article',
          pluralName: 'articles',
          displayName: 'Article',
          attributes: {
            title: { type: 'string' },
          },
        });
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
      },
    });

    publicClient = createClient(ctx.server);
    const adminClient = await createAdminClient(ctx.server, SUPER_ADMIN);
    await grantPublicActions(adminClient, ['api::article.article.find']);
  });

  afterAll(stopAllServers);

  test('serves GraphQL queries and GraphiQL playground out of the box with Yoga', async () => {
    const queryRes = await publicClient.post('/graphql', {
      body: { query: '{ articles { documentId title } }' },
    });

    expect(queryRes.status).toBe(200);
    expect(queryRes.body.errors).toBeUndefined();
    expect(Array.isArray(queryRes.body.data.articles)).toBe(true);

    const playgroundRes = await request(ctx.server, '/graphql', {
      headers: { accept: 'text/html' },
    });

    expect(playgroundRes.status).toBe(200);
    expect(playgroundRes.headers.get('content-type') ?? '').toContain('text/html');
    expect(playgroundRes.body).toContain('GraphiQL');
  });
});
