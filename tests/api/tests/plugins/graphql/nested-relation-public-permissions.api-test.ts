import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  scaffoldDependency,
  scaffoldPlugin,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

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

const memberUID: UID.ContentType = 'api::operation-limit-member.operation-limit-member';
const groupUID: UID.ContentType = 'api::operation-limit-group.operation-limit-group';

const groupFindAction = 'api::operation-limit-group.operation-limit-group.find';
const memberFindAction = 'api::operation-limit-member.operation-limit-member.find';

const shallowQuery = /* GraphQL */ `
  query ShallowOperationLimitGroups {
    operationLimitGroups(pagination: { pageSize: 2 }) {
      documentId
      name
    }
  }
`;

const nestedQuery = /* GraphQL */ `
  query BoundedNestedOperationLimitGroups {
    operationLimitGroups(pagination: { pageSize: 2 }) {
      documentId
      name
      members(pagination: { pageSize: 2 }) {
        documentId
        name
        groups(pagination: { pageSize: 2 }) {
          documentId
          name
        }
      }
    }
  }
`;

/** Users & Permissions role permissions, as `GET /users-permissions/roles/:id` returns them. */
type RolePermissions = Record<
  string,
  { controllers: Record<string, Record<string, { enabled: boolean; policy: string }>> }
>;

let ctx: TestApp;
let adminRq: Client;
let publicRequest: Client;
let publicRole: { id: Data.ID };

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const setEnabledActions = async (actions: string[]) => {
  const roleRes = await adminRq.get(`/users-permissions/roles/${publicRole.id}`);
  expect(roleRes.status).toBe(200);
  const permissions: RolePermissions = clone(roleRes.body.role.permissions);

  for (const action of actions) {
    const [type, controller, name] = action.split('.');
    permissions[type] = permissions[type] || { controllers: {} };
    permissions[type].controllers = permissions[type].controllers || {};
    permissions[type].controllers[controller] = permissions[type].controllers[controller] || {};
    permissions[type].controllers[controller][name] = { enabled: true, policy: '' };
  }

  const updateRes = await adminRq.put(`/users-permissions/roles/${publicRole.id}`, {
    body: { permissions },
  });
  expect(updateRes.status).toBe(200);
};

const executeAnonymousQuery = async (
  query: string
): Promise<{ statusCode: number; body: Response['body'] }> => {
  const res = await publicRequest.post('/graphql', { body: { query } });
  return { statusCode: res.status, body: res.body };
};

describe('GraphQL nested-relation public permission reachability', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-nested-relation-public-permissions',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        // The reproduction must use v5 syntax, whatever the env says
        scaffoldPlugin(app, 'graphql', { config: { v4CompatibilityMode: false } });
        scaffoldContentType(app, {
          singularName: 'operation-limit-member',
          pluralName: 'operation-limit-members',
          displayName: 'Operation Limit Member',
          draftAndPublish: false,
          attributes: {
            name: {
              type: 'string',
            },
            groups: {
              type: 'relation',
              relation: 'manyToMany',
              target: groupUID,
              mappedBy: 'members',
            },
          },
        });
        scaffoldContentType(app, {
          singularName: 'operation-limit-group',
          pluralName: 'operation-limit-groups',
          displayName: 'Operation Limit Group',
          draftAndPublish: false,
          attributes: {
            name: {
              type: 'string',
            },
            members: {
              type: 'relation',
              relation: 'manyToMany',
              target: memberUID,
              inversedBy: 'groups',
            },
          },
        });
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
        entries: [
          { uid: memberUID, data: { name: 'Member 1' }, ref: 'member-1' },
          { uid: memberUID, data: { name: 'Member 2' }, ref: 'member-2' },
          ...['Group 1', 'Group 2'].map((name) => ({
            uid: groupUID,
            data: {
              name,
              members: {
                connect: [
                  { documentId: { $ref: 'member-1' } },
                  { documentId: { $ref: 'member-2' } },
                ],
              },
            },
          })),
        ],
      },
    });
    publicRequest = createClient(ctx.server);
    adminRq = await createAdminClient(ctx.server, SUPER_ADMIN);

    const config = await request(ctx.server, '/api/tests/config', {
      query: { path: 'plugin::graphql.v4CompatibilityMode' },
    });
    expect(config.body.value).toBe(false);

    const rolesRes = await adminRq.get('/users-permissions/roles');
    expect(rolesRes.status).toBe(200);
    publicRole = rolesRes.body.roles.find((role: { type: string }) => role.type === 'public');
  });

  afterAll(stopAllServers);

  test('requires a public root find scope before the operation is reachable', async () => {
    const response = await executeAnonymousQuery(shallowQuery);

    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({
      data: null,
      errors: [{ message: 'Forbidden access' }],
    });
  });

  test('requires a public find scope for each nested relation target', async () => {
    await setEnabledActions([groupFindAction]);
    const response = await executeAnonymousQuery(nestedQuery);

    expect(response.statusCode).toBe(200);
    expect(response.body.data).toEqual({ operationLimitGroups: [null, null] });
    expect(response.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: 'Forbidden access',
          path: ['operationLimitGroups', 0, 'members'],
        }),
      ])
    );
  });

  test('allows bounded direct-v5 nested selections when every public find scope is granted', async () => {
    await setEnabledActions([groupFindAction, memberFindAction]);

    const shallow = await executeAnonymousQuery(shallowQuery);
    const nested = await executeAnonymousQuery(nestedQuery);

    expect(shallow.statusCode).toBe(200);
    expect(shallow.body.errors).toBeUndefined();
    expect(shallow.body.data.operationLimitGroups).toHaveLength(2);

    expect(nested.statusCode).toBe(200);
    expect(nested.body.errors).toBeUndefined();
    expect(nested.body.data.operationLimitGroups).toHaveLength(2);
    expect(nested.body.data.operationLimitGroups[0].members).toHaveLength(2);
    expect(nested.body.data.operationLimitGroups[0].members[0].groups).toHaveLength(2);
  });
});
