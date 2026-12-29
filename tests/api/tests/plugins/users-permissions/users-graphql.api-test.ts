import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { Data, UID } from '@strapi/types';
import {
  queryDb,
  runInServer,
  scaffoldComponent,
  scaffoldDependency,
  scaffoldPlugin,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  request,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type Response,
  type TestApp,
} from '../../helpers';

interface GraphQLBody {
  query: string;
  variables?: Record<string, unknown>;
}

// The queries read `data { id attributes { … } }`
const V4_COMPATIBILITY_ENV = { STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE: 'true' };

// Test a simple default API with no relations
describe('Simple Test GraphQL Users API End to End', () => {
  let ctx: TestApp;
  let rq: Client;
  let graphqlQuery: (body: GraphQLBody | GraphQLBody[]) => Promise<Response>;
  const user = {
    username: 'User 1',
    email: 'user1@strapi.io',
    password: 'test1234',
  };
  const data: { user: Record<string, unknown> } = { user: {} };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'up-users-graphql',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldPlugin(app, 'users-permissions', {
          config: { ratelimit: { interval: { min: 5 }, max: 1 } },
        });
        scaffoldPlugin(app, 'graphql', {
          config: { apolloServer: { allowBatchedHttpRequests: true } },
        });
        scaffoldServerScript(app, path.join(__dirname, 'server/users-graphql.js'));
      },
      env: V4_COMPATIBILITY_ENV,
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });
    rq = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });

    const rateLimit = await request(ctx.server, '/api/tests/rate-limit', {
      method: 'POST',
      body: { enabled: true },
    });
    expect(rateLimit.status).toBe(200);

    graphqlQuery = (body) => {
      return rq.post('/graphql', { body });
    };
  });

  afterAll(stopAllServers);

  describe('Test register and login', () => {
    const forgotPasswordMutation = /* GraphQL */ `
      mutation forgotPassword($email: String!) {
        forgotPassword(email: $email) {
          ok
        }
      }
    `;

    const expectRateLimitError = (body: { errors?: Array<{ message: string }> }) => {
      expect(
        body.errors?.some((error) => error.message === 'Too many requests, please try again later.')
      ).toBe(true);
    };

    test('Rate limits repeated forgotPassword mutations', async () => {
      const responses: Response[] = [];

      for (let attempt = 0; attempt < 2; attempt += 1) {
        responses.push(
          await graphqlQuery({
            query: forgotPasswordMutation,
            variables: {
              email: 'missing-user-rate-limit@strapi.io',
            },
          })
        );
      }

      expect(responses.every((res) => res.status === 200)).toBe(true);
      expect(responses.some((res) => res.body.data?.forgotPassword?.ok === true)).toBe(true);
      expect(responses.some((res) => res.body.errors)).toBe(true);
      expectRateLimitError(responses.find((res) => res.body.errors)!.body);
    });

    test('Shares the forgotPassword rate-limit bucket with REST', async () => {
      const email = 'rest-graphql-shared-bucket@strapi.io';
      const restResponse = await rq.post('/api/auth/forgot-password', { body: { email } });
      const graphqlResponse = await graphqlQuery({
        query: forgotPasswordMutation,
        variables: { email },
      });

      expect(restResponse.status).toBe(200);
      expect(graphqlResponse.status).toBe(200);
      expectRateLimitError(graphqlResponse.body);
    });

    test('Isolates request state for batched forgotPassword mutations', async () => {
      const emails = [
        'batch-decoy-one@strapi.io',
        'batch-decoy-two@strapi.io',
        'batch-target@strapi.io',
      ];
      const authenticatedRole = await queryDb<{ id: Data.ID }>(
        ctx.server,
        'plugin::users-permissions.role',
        'findOne',
        { where: { type: 'authenticated' } }
      );
      const createdUsers: Array<{ id: Data.ID }> = [];
      await runInServer(ctx.server, 'users-graphql', 'takeSentEmails');

      try {
        for (const [index, email] of emails.entries()) {
          createdUsers.push(
            await queryDb<{ id: Data.ID }>(ctx.server, 'plugin::users-permissions.user', 'create', {
              data: {
                username: `batch-user-${index}`,
                email,
                password: 'test1234',
                provider: 'local',
                confirmed: true,
                role: authenticatedRole.id,
              },
            })
          );
        }

        const response = await graphqlQuery(
          emails.map((email) => ({
            query: forgotPasswordMutation,
            variables: { email },
          }))
        );

        expect(response.status).toBe(200);
        expect(response.body).toHaveLength(emails.length);
        expect(response.body).toEqual(
          expect.arrayContaining(emails.map(() => ({ data: { forgotPassword: { ok: true } } })))
        );
        const sentEmails = await runInServer<Array<{ to: string }>>(
          ctx.server,
          'users-graphql',
          'takeSentEmails'
        );
        expect(sentEmails).toHaveLength(emails.length);
        expect(sentEmails.map((message) => message.to).sort()).toEqual([...emails].sort());

        const targetResponse = await graphqlQuery({
          query: forgotPasswordMutation,
          variables: { email: emails.at(-1) },
        });
        expectRateLimitError(targetResponse.body);
      } finally {
        await queryDb(ctx.server, 'plugin::users-permissions.user', 'deleteMany', {
          where: { id: { $in: createdUsers.map(({ id }) => id) } },
        });
      }
    });

    test('Rate limits resetPassword before repeat invalid-code validation', async () => {
      const resetPasswordMutation = /* GraphQL */ `
        mutation resetPassword($code: String!, $password: String!, $passwordConfirmation: String!) {
          resetPassword(
            code: $code
            password: $password
            passwordConfirmation: $passwordConfirmation
          ) {
            jwt
          }
        }
      `;
      const invalidAttempt = () =>
        graphqlQuery({
          query: resetPasswordMutation,
          variables: {
            code: 'invalid-reset-code',
            password: 'Strapi1234',
            passwordConfirmation: 'Strapi1234',
          },
        });

      const firstResponse = await invalidAttempt();
      const secondResponse = await invalidAttempt();

      expect(firstResponse.status).toBe(200);
      expect(firstResponse.body.errors).toBeDefined();
      expect(firstResponse.body.errors[0].message).not.toBe(
        'Too many requests, please try again later.'
      );
      expect(secondResponse.status).toBe(200);
      expectRateLimitError(secondResponse.body);
    });

    test('Register a user', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation register($input: UsersPermissionsRegisterInput!) {
            register(input: $input) {
              jwt
              user {
                id
                documentId
                email
              }
            }
          }
        `,
        variables: {
          input: user,
        },
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body).toMatchObject({
        data: {
          register: {
            jwt: expect.any(String),
            user: {
              id: expect.any(String),
              email: user.email,
            },
          },
        },
      });

      const secondRes = await graphqlQuery({
        query: /* GraphQL */ `
          mutation register($input: UsersPermissionsRegisterInput!) {
            register(input: $input) {
              jwt
            }
          }
        `,
        variables: { input: user },
      });
      expectRateLimitError(secondRes.body);

      data.user = res.body.data.register.user;
    });

    test('Log in a user', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation login($input: UsersPermissionsLoginInput!) {
            login(input: $input) {
              jwt
              user {
                id
                documentId
                email
              }
            }
          }
        `,
        variables: {
          input: {
            identifier: user.username,
            password: user.password,
          },
        },
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body).toMatchObject({
        data: {
          login: {
            jwt: expect.any(String),
            user: {
              id: expect.any(String),
              email: user.email,
            },
          },
        },
      });

      data.user = res.body.data.login.user;

      const secondRes = await graphqlQuery({
        query: /* GraphQL */ `
          mutation login($input: UsersPermissionsLoginInput!) {
            login(input: $input) {
              jwt
            }
          }
        `,
        variables: {
          input: {
            identifier: user.username,
            password: user.password,
          },
        },
      });
      expectRateLimitError(secondRes.body);
    });

    test('Rate limits repeated changePassword mutations after controller authentication rejects', async () => {
      const changePasswordMutation = /* GraphQL */ `
        mutation changePassword(
          $currentPassword: String!
          $password: String!
          $passwordConfirmation: String!
        ) {
          changePassword(
            currentPassword: $currentPassword
            password: $password
            passwordConfirmation: $passwordConfirmation
          ) {
            jwt
          }
        }
      `;
      const variables = {
        currentPassword: user.password,
        password: 'new-test1234',
        passwordConfirmation: 'new-test1234',
      };
      const firstResponse = await graphqlQuery({ query: changePasswordMutation, variables });
      const secondResponse = await graphqlQuery({ query: changePasswordMutation, variables });

      expect(firstResponse.body.errors?.[0].message).toBe(
        'You must be authenticated to reset your password'
      );
      expectRateLimitError(secondResponse.body);
    });

    test('Update a user', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation updateUser($documentId: ID!, $data: UsersPermissionsUserInput!) {
            updateUsersPermissionsUser(documentId: $documentId, data: $data) {
              data {
                attributes {
                  username
                  email
                }
              }
            }
          }
        `,
        variables: {
          documentId: data.user.documentId,
          data: { username: 'User Test' },
        },
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body).toMatchObject({
        data: {
          updateUsersPermissionsUser: {
            data: {
              attributes: {
                username: 'User Test',
                email: data.user.email,
              },
            },
          },
        },
      });
    });

    // Regression for https://github.com/strapi/strapi/issues/24343 — the `role`
    // relation is exposed as an `ID` scalar in GraphQL, so it must accept a
    // `documentId` string (the v5 default), consistent with REST. A numeric id
    // worked already; a documentId previously failed validation downstream.
    test('Update a user role by documentId', async () => {
      const role = await queryDb<{ id: Data.ID; documentId: Data.DocumentID }>(
        ctx.server,
        'plugin::users-permissions.role',
        'findOne',
        { where: { type: 'authenticated' } }
      );

      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation updateUser($documentId: ID!, $data: UsersPermissionsUserInput!) {
            updateUsersPermissionsUser(documentId: $documentId, data: $data) {
              data {
                attributes {
                  username
                }
              }
            }
          }
        `,
        variables: {
          documentId: data.user.documentId,
          data: { role: role.documentId },
        },
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body.errors).toBeUndefined();
      expect(body.data.updateUsersPermissionsUser.data.attributes.username).toBe('User Test');

      // Verify the role was actually assigned (not just that the mutation
      // returned without error).
      const updated = await queryDb<{ role: { id: Data.ID } }>(
        ctx.server,
        'plugin::users-permissions.user',
        'findOne',
        { where: { id: data.user.id }, populate: ['role'] }
      );
      expect(updated.role.id).toBe(role.id);
    });

    test('Delete a user', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation deleteUser($documentId: ID!) {
            deleteUsersPermissionsUser(documentId: $documentId) {
              data {
                attributes {
                  username
                  email
                }
              }
            }
          }
        `,
        variables: {
          documentId: data.user.documentId,
        },
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body).toMatchObject({
        data: {
          deleteUsersPermissionsUser: {
            data: {
              attributes: {
                username: 'User Test',
                email: data.user.email,
              },
            },
          },
        },
      });
    });
  });
});

// Test with attributes such as components, relations..
describe('Advanced Test GraphQL Users API End to End', () => {
  let ctx: TestApp;
  let rq: Client;
  let authReq: Client;
  let graphqlQuery: (body: GraphQLBody) => Promise<Response>;
  const user = {
    username: 'User 2',
    email: 'user2@strapi.io',
    password: 'test1234',
  };
  const component = {
    displayName: 'somecomponent',
    attributes: {
      name: {
        type: 'string',
      },
      isTesting: {
        type: 'boolean',
      },
    },
  };
  const data: { user: Record<string, unknown> } = { user: {} };

  const bootId = async () => {
    const res = await request(ctx.server, '/api/tests/boot');
    expect(res.status).toBe(200);
    const { bootId: id }: { bootId: string } = res.body;
    return id;
  };

  const connect = async () => {
    rq = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
    authReq = await createAdminClient(ctx.server, SUPER_ADMIN);

    graphqlQuery = (body) => {
      return rq.post('/graphql', { body });
    };
  };

  // The Content-Type Builder restarts Strapi after a schema change
  const restart = async (previousBootId: string) => {
    await vi.waitFor(async () => expect(await bootId()).not.toBe(previousBootId), {
      timeout: 30_000,
      interval: 100,
    });
    await connect();
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'up-users-graphql-advanced',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldComponent(app, { uid: 'default.somecomponent', ...component });
      },
      env: V4_COMPATIBILITY_ENV,
      seed: {
        adminUsers: [SUPER_ADMIN],
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
    });
    await connect();
  });

  afterAll(stopAllServers);

  test('Update user to add component attribute', async () => {
    const uid: UID.ContentType = 'plugin::users-permissions.user';
    const previousBootId = await bootId();

    const res = await authReq.put(`/content-type-builder/content-types/${uid}`, {
      body: {
        contentType: {
          displayName: 'User',
          singularName: 'user',
          pluralName: 'users',
          description: '',
          kind: 'collectionType',
          collectionName: 'up_users',
          attributes: {
            username: {
              type: 'string',
              minLength: 3,
              unique: true,
              configurable: false,
              required: true,
            },
            email: {
              type: 'email',
              minLength: 6,
              configurable: false,
              required: true,
            },
            provider: {
              type: 'string',
              configurable: false,
            },
            password: {
              type: 'password',
              minLength: 6,
              configurable: false,
              private: true,
            },
            resetPasswordToken: {
              type: 'string',
              configurable: false,
              private: true,
            },
            confirmationToken: {
              type: 'string',
              configurable: false,
              private: true,
            },
            confirmed: {
              type: 'boolean',
              default: false,
              configurable: false,
            },
            blocked: {
              type: 'boolean',
              default: false,
              configurable: false,
            },
            role: {
              type: 'relation',
              relation: 'manyToOne',
              target: 'plugin::users-permissions.role',
              inversedBy: 'users',
              configurable: false,
            },
            someComponent: {
              type: 'component',
              repeatable: false,
              component: 'default.somecomponent',
            },
          },
        },
      },
    });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      data: {
        uid,
      },
    });

    await restart(previousBootId);
  });

  describe('Test register and login with component', () => {
    test('Register a user', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation register($input: UsersPermissionsRegisterInput!) {
            register(input: $input) {
              jwt
              user {
                id
                documentId
                email
              }
            }
          }
        `,
        variables: {
          input: user,
        },
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body).toMatchObject({
        data: {
          register: {
            jwt: expect.any(String),
            user: {
              id: expect.any(String),
              email: user.email,
            },
          },
        },
      });

      data.user = res.body.data.register.user;
    });

    test('Log in a user', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation login($input: UsersPermissionsLoginInput!) {
            login(input: $input) {
              jwt
              user {
                id
                documentId
                email
              }
            }
          }
        `,
        variables: {
          input: {
            identifier: user.username,
            password: user.password,
          },
        },
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body).toMatchObject({
        data: {
          login: {
            jwt: expect.any(String),
            user: {
              id: expect.any(String),
              email: user.email,
            },
          },
        },
      });

      data.user = res.body.data.login.user;
    });

    test('Update a user', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation updateUser($documentId: ID!, $data: UsersPermissionsUserInput!) {
            updateUsersPermissionsUser(documentId: $documentId, data: $data) {
              data {
                attributes {
                  username
                  email
                  someComponent {
                    name
                    isTesting
                  }
                }
              }
            }
          }
        `,
        variables: {
          documentId: data.user.documentId,
          data: {
            username: 'User Test',
            someComponent: { name: 'Changed Name', isTesting: false },
          },
        },
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body).toMatchObject({
        data: {
          updateUsersPermissionsUser: {
            data: {
              attributes: {
                username: 'User Test',
                email: data.user.email,
                someComponent: {
                  name: 'Changed Name',
                  isTesting: false,
                },
              },
            },
          },
        },
      });
    });

    test('Delete a user', async () => {
      const res = await graphqlQuery({
        query: /* GraphQL */ `
          mutation deleteUser($documentId: ID!) {
            deleteUsersPermissionsUser(documentId: $documentId) {
              data {
                attributes {
                  username
                  email
                  someComponent {
                    name
                    isTesting
                  }
                }
              }
            }
          }
        `,
        variables: {
          documentId: data.user.documentId,
        },
      });

      const { body } = res;

      expect(res.status).toBe(200);
      expect(body).toMatchObject({
        data: {
          deleteUsersPermissionsUser: {
            data: {
              attributes: {
                username: 'User Test',
                email: data.user.email,
                someComponent: null,
              },
            },
          },
        },
      });
    });
  });
});
