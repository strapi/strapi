/**
 * Integration test for the content-type-builder schema management apis
 */
import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';
import type { Rq } from '../content-manager/utils/rq';
import { bootId, createAdminRq, ignoreSchemaFileChanges, waitForRestart } from './utils/restart';

let ctx: TestApp;
let rq: Rq;

describe('Content Type Builder - Schema', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'ctb-schema',
      scaffold(app) {
        ignoreSchemaFileChanges(app);
        scaffoldServerScript(app, path.join(__dirname, 'server/reload.js'));
      },
    });
    rq = await createAdminRq(ctx.server);
  });

  afterAll(stopAllServers);

  describe('GET /content-type-builder/schema', () => {
    test('Get schema', async () => {
      const res = await rq({
        method: 'GET',
        url: '/content-type-builder/schema',
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty('data');
      expect(res.body.data).toHaveProperty('contentTypes');
      expect(res.body.data).toHaveProperty('components');

      // Check that the content types and components are maps of objects
      expect(res.body.data.contentTypes).toBeInstanceOf(Object);
      expect(res.body.data.components).toBeInstanceOf(Object);
    });
  });

  describe('POST /content-type-builder/update-schema', () => {
    describe('Test for invalid schema update', () => {
      test('Invalid action name on content type', async () => {
        const res = await rq({
          method: 'POST',
          url: '/content-type-builder/update-schema',
          body: {
            data: {
              contentTypes: [
                {
                  action: 'invalid-action',
                  uid: 'api::schema-test.schema-test',
                  displayName: 'Schema Test',
                  singularName: 'schema-test',
                  pluralName: 'schema-tests',
                  kind: 'collectionType',
                  draftAndPublish: false,
                  attributes: [
                    {
                      action: 'create',
                      name: 'title',
                      properties: {
                        type: 'string',
                      },
                    },
                  ],
                },
              ],
              components: [],
            },
          },
        });

        expect(res.statusCode).toBe(400);
      });

      test('Invalid action name on component', async () => {
        const res = await rq({
          method: 'POST',
          url: '/content-type-builder/update-schema',
          body: {
            data: {
              contentTypes: [],
              components: [
                {
                  action: 'invalid-action',
                  uid: 'basic.test-component',
                  displayName: 'Test Component',
                  category: 'basic',
                  attributes: [
                    {
                      action: 'create',
                      name: 'name',
                      properties: {
                        type: 'string',
                      },
                    },
                  ],
                },
              ],
            },
          },
        });

        expect(res.statusCode).toBe(400);
      });

      test('Trying to create an existing content type', async () => {
        const previousBootId = await bootId(ctx.server);

        // First create the content type
        const created = await rq({
          method: 'POST',
          url: '/content-type-builder/update-schema',
          body: {
            data: {
              contentTypes: [
                {
                  action: 'create',
                  uid: 'api::schema-duplicate.schema-duplicate',
                  displayName: 'Schema Duplicate',
                  singularName: 'schema-duplicate',
                  pluralName: 'schema-duplicates',
                  kind: 'collectionType',
                  draftAndPublish: false,
                  attributes: [
                    {
                      action: 'create',
                      name: 'title',
                      properties: {
                        type: 'string',
                      },
                    },
                  ],
                },
              ],
              components: [],
            },
          },
        });

        expect(created.statusCode).toBe(200);
        rq = await waitForRestart(ctx.server, previousBootId);

        // Now try to create it again
        const res = await rq({
          method: 'POST',
          url: '/content-type-builder/update-schema',
          body: {
            data: {
              contentTypes: [
                {
                  action: 'create',
                  uid: 'api::schema-duplicate.schema-duplicate', // Same UID as before
                  displayName: 'Schema Duplicate Again',
                  singularName: 'schema-duplicate',
                  pluralName: 'schema-duplicates',
                  kind: 'collectionType',
                  draftAndPublish: false,
                  attributes: [
                    {
                      action: 'create',
                      name: 'title',
                      properties: {
                        type: 'string',
                      },
                    },
                  ],
                },
              ],
              components: [],
            },
          },
        });

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({ error: 'contentType.alreadyExists' });
      });

      test('Trying to create an existing component', async () => {
        const previousBootId = await bootId(ctx.server);

        // First create the component
        const created = await rq({
          method: 'POST',
          url: '/content-type-builder/update-schema',
          body: {
            data: {
              contentTypes: [],
              components: [
                {
                  action: 'create',
                  uid: 'basic.duplicate-component',
                  displayName: 'Duplicate Component',
                  category: 'basic',
                  attributes: [
                    {
                      action: 'create',
                      name: 'name',
                      properties: {
                        type: 'string',
                      },
                    },
                  ],
                },
              ],
            },
          },
        });

        expect(created.statusCode).toBe(200);
        rq = await waitForRestart(ctx.server, previousBootId);

        // Now try to create it again
        const res = await rq({
          method: 'POST',
          url: '/content-type-builder/update-schema',
          body: {
            data: {
              contentTypes: [],
              components: [
                {
                  action: 'create',
                  uid: 'basic.duplicate-component', // Same UID as before
                  displayName: 'Duplicate component',
                  category: 'basic',
                  attributes: [
                    {
                      action: 'create',
                      name: 'name',
                      properties: {
                        type: 'string',
                      },
                    },
                  ],
                },
              ],
            },
          },
        });

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({ error: 'component.alreadyExists' });
      });
    });

    describe('Attribute validation', () => {
      test.todo('string');
      test.todo('text');
      test.todo('integer');
      test.todo('boolean');
      test.todo('float');
      test.todo('decimal');
      test.todo('biginteger');
      test.todo('time');
      test.todo('date');
      test.todo('datetime');
      test.todo('timestamp');
      test.todo('ui');
      test.todo('component');
      test.todo('dynamiczone');
      test.todo('relation');
      test.todo('media');
      test.todo('json');
      test.todo('enumeration');
      test.todo('password');
      test.todo('email');
      test.todo('uid');
      test.todo('richtext');
      test.todo('blocks');
      test.todo('customField');
    });

    test('Successful schema update with content type creation', async () => {
      const previousBootId = await bootId(ctx.server);

      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/update-schema',
        body: {
          data: {
            contentTypes: [
              {
                action: 'create',
                uid: 'api::schema-test.schema-test',
                displayName: 'Schema Test',
                singularName: 'schema-test',
                pluralName: 'schema-tests',
                kind: 'collectionType',
                draftAndPublish: false,
                attributes: [
                  {
                    action: 'create',
                    name: 'title',
                    properties: {
                      type: 'string',
                    },
                  },
                ],
              },
            ],
            components: [],
          },
        },
      });

      expect(res.statusCode).toBe(200);
      rq = await waitForRestart(ctx.server, previousBootId);
    });

    test('Sending create action on existing attribute does not throw an error', async () => {
      const previousBootId = await bootId(ctx.server);

      // update a content-type
      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/update-schema',
        body: {
          data: {
            contentTypes: [
              {
                action: 'update',
                uid: 'api::schema-test.schema-test',
                displayName: 'Schema Test',
                draftAndPublish: false,
                attributes: [
                  {
                    action: 'create',
                    name: 'title',
                    properties: {
                      type: 'string',
                    },
                  },
                ],
              },
            ],
            components: [],
          },
        },
      });

      expect(res.statusCode).toBe(200);
      rq = await waitForRestart(ctx.server, previousBootId);
    });

    test('Sending delete action on non-existing attribute does not throw an error', async () => {
      const previousBootId = await bootId(ctx.server);

      // update a content-type
      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/update-schema',
        body: {
          data: {
            contentTypes: [
              {
                action: 'update',
                uid: 'api::schema-test.schema-test',
                displayName: 'Schema Test',
                draftAndPublish: false,
                attributes: [
                  {
                    action: 'delete',
                    name: 'non-existing-attribute',
                    properties: {
                      type: 'string',
                    },
                  },
                ],
              },
            ],
            components: [],
          },
        },
      });

      expect(res.statusCode).toBe(200);
      rq = await waitForRestart(ctx.server, previousBootId);
    });

    test('Schema update with component creation', async () => {
      const previousBootId = await bootId(ctx.server);

      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/update-schema',
        body: {
          data: {
            contentTypes: [],
            components: [
              {
                action: 'create',
                uid: 'basic.test-component',
                displayName: 'Test Component',
                category: 'basic',
                attributes: [
                  {
                    action: 'create',
                    name: 'name',
                    properties: {
                      type: 'string',
                    },
                  },
                ],
              },
            ],
          },
        },
      });

      expect(res.statusCode).toBe(200);
      rq = await waitForRestart(ctx.server, previousBootId);
    });

    test('Schema update with mixed operations', async () => {
      let previousBootId = await bootId(ctx.server);

      // Create a content type that we'll modify in this test
      const created = await rq({
        method: 'POST',
        url: '/content-type-builder/update-schema',
        body: {
          data: {
            contentTypes: [
              {
                action: 'create',
                uid: 'api::schema-component-test.schema-component-test',
                displayName: 'Schema Component Test',
                singularName: 'schema-component-test',
                pluralName: 'schema-component-tests',
                kind: 'collectionType',
                draftAndPublish: false,
                attributes: [
                  {
                    action: 'create',
                    name: 'title',
                    properties: {
                      type: 'string',
                    },
                  },
                ],
              },
            ],
            components: [],
          },
        },
      });

      expect(created.statusCode).toBe(200);
      rq = await waitForRestart(ctx.server, previousBootId);
      previousBootId = await bootId(ctx.server);

      // Now update the content type, add a component, and modify some attributes
      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/update-schema',
        body: {
          data: {
            contentTypes: [
              {
                action: 'update',
                uid: 'api::schema-component-test.schema-component-test',
                displayName: 'Schema Test',
                draftAndPublish: false,
                attributes: [
                  {
                    action: 'update',
                    name: 'title',
                    properties: {
                      type: 'string',
                      required: true,
                    },
                  },
                  {
                    action: 'create',
                    name: 'description',
                    properties: {
                      type: 'text',
                    },
                  },
                ],
              },
            ],
            components: [
              {
                action: 'update',
                uid: 'basic.test-component',
                category: 'basic',
                displayName: 'Test component',
                attributes: [
                  {
                    action: 'update',
                    name: 'name',
                    properties: {
                      type: 'string',
                    },
                  },
                  {
                    action: 'create',
                    name: 'count',
                    properties: {
                      type: 'integer',
                    },
                  },
                ],
              },
            ],
          },
        },
      });

      expect(res.statusCode).toBe(200);
      rq = await waitForRestart(ctx.server, previousBootId);
    });

    test('Schema update with attribute deletion', async () => {
      const previousBootId = await bootId(ctx.server);

      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/update-schema',
        body: {
          data: {
            contentTypes: [
              {
                action: 'update',
                uid: 'api::schema-component-test.schema-component-test',
                displayName: 'Schema Test',
                draftAndPublish: false,
                attributes: [
                  {
                    action: 'update',
                    name: 'title',
                    properties: {
                      type: 'string',
                      required: true,
                    },
                  },
                  {
                    action: 'delete',
                    name: 'description',
                    properties: {
                      type: 'text',
                    },
                  },
                ],
              },
            ],
            components: [],
          },
        },
      });

      expect(res.statusCode).toBe(200);
      rq = await waitForRestart(ctx.server, previousBootId);
    });

    test('Schema update with content type deletion', async () => {
      const previousBootId = await bootId(ctx.server);

      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/update-schema',
        body: {
          data: {
            contentTypes: [
              {
                action: 'delete',
                uid: 'api::schema-test.schema-test',
              },
              {
                action: 'delete',
                uid: 'api::schema-component-test.schema-component-test',
              },
            ],
            components: [
              {
                action: 'delete',
                uid: 'basic.test-component',
              },
            ],
          },
        },
      });

      expect(res.statusCode).toBe(200);
      rq = await waitForRestart(ctx.server, previousBootId);
    });

    test('Updating an unknown component answers 400 component.notFound', async () => {
      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/update-schema',
        body: {
          data: {
            components: [
              {
                action: 'update',
                uid: 'basic.does-not-exist',
                category: 'basic',
                displayName: 'Does Not Exist',
                attributes: [{ action: 'update', name: 'name', properties: { type: 'string' } }],
              },
            ],
          },
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ error: 'component.notFound' });
    });

    describe('Component pluginOptions', () => {
      const uid: UID.Component = 'basic.plugin-options';

      const getComponent = () =>
        rq({ method: 'GET', url: `/content-type-builder/components/${uid}` });

      test('Component and field pluginOptions survive a create and an update', async () => {
        let previousBootId = await bootId(ctx.server);

        const create = await rq({
          method: 'POST',
          url: '/content-type-builder/update-schema',
          body: {
            data: {
              components: [
                {
                  action: 'create',
                  uid,
                  category: 'basic',
                  displayName: 'Plugin Options',
                  pluginOptions: { pluginName: { option: true } },
                  attributes: [{ action: 'create', name: 'name', properties: { type: 'string' } }],
                },
              ],
            },
          },
        });
        expect(create.statusCode).toBe(200);

        rq = await waitForRestart(ctx.server, previousBootId);

        const created = await getComponent();
        expect(created.statusCode).toBe(200);
        expect(created.body.data.schema.pluginOptions).toEqual({ pluginName: { option: true } });

        previousBootId = await bootId(ctx.server);

        const update = await rq({
          method: 'POST',
          url: '/content-type-builder/update-schema',
          body: {
            data: {
              components: [
                {
                  action: 'update',
                  uid,
                  category: 'basic',
                  displayName: 'Plugin Options',
                  pluginOptions: { pluginName: { option: false } },
                  attributes: [
                    {
                      action: 'update',
                      name: 'name',
                      properties: {
                        type: 'string',
                        pluginOptions: { pluginName: { option: true } },
                      },
                    },
                  ],
                },
              ],
            },
          },
        });
        expect(update.statusCode).toBe(200);

        rq = await waitForRestart(ctx.server, previousBootId);

        const updated = await getComponent();
        expect(updated.statusCode).toBe(200);
        expect(updated.body.data.schema.pluginOptions).toEqual({ pluginName: { option: false } });
        expect(updated.body.data.schema.attributes.name).toMatchObject({
          type: 'string',
          pluginOptions: { pluginName: { option: true } },
        });
      });
    });
  });

  describe('GET /content-type-builder/update-schema-status', () => {
    test('Get update schema status', async () => {
      const res = await rq({
        method: 'GET',
        url: '/content-type-builder/update-schema-status',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty('data');
      expect(res.body.data).toHaveProperty('isUpdating');
      expect(typeof res.body.data.isUpdating).toBe('boolean');
    });

    test('Cannot update schema while already updating', async () => {
      const reqBody = {
        method: 'POST' as const,
        url: '/content-type-builder/update-schema',
        body: {
          data: {
            contentTypes: [
              {
                action: 'create',
                uid: 'api::blocked-update.blocked-update',
                displayName: 'Blocked Update',
                singularName: 'blocked-update',
                pluralName: 'blocked-updates',
                kind: 'collectionType',
                draftAndPublish: false,
                attributes: [
                  {
                    action: 'create',
                    name: 'title',
                    properties: {
                      type: 'string',
                    },
                  },
                ],
              },
            ],
            components: [],
          },
        },
      };

      // A restart after the first save would close the socket of the second request
      await runInServer(ctx.server, 'reload', 'skipNextReload');

      // Either request may acquire the lock first; the invariant is one success and one conflict.
      const [resA, resB] = await Promise.all([rq(reqBody), rq(reqBody)]);
      const responses = [resA, resB];

      expect(responses.map((res) => res.statusCode).sort()).toEqual([200, 409]);

      const blocked = responses.find((res) => res.statusCode === 409);
      expect(blocked?.body).toMatchObject({
        error: {
          message: 'Schema update is already in progress.',
          name: 'ConflictError',
        },
      });

      await ctx.server.restart();
      rq = await createAdminRq(ctx.server);
    });
  });
});
