// `strapi.contentAPI.validate.input()` is what the Direct API tests check: they call it in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, test } from 'vitest';
import {
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type App,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { createClient, setupApp, type TestApp } from '../../../../helpers';
import {
  createFixtures,
  sanitizeFixtures,
  scaffoldFixtures,
  type Fixture,
} from '../../utils/fixtures';
import { asRq, type Rq } from '../../utils/rq';
import { fixtures, schemas } from './resources';

let ctx: TestApp;
let rq: Rq;
let data: Record<string, Fixture[]>;

const addSchemas = (app: App) => {
  for (const component of Object.values(schemas.components)) {
    scaffoldComponent(app, component);
  }

  for (const contentType of Object.values(schemas['content-types'])) {
    scaffoldContentType(app, contentType);
  }
};

const addFixtures = async () => {
  const creationOrder: UID.ContentType[] = ['api::relation.relation', 'api::document.document'];
  const created: Record<string, Fixture[]> = {};

  for (const uid of creationOrder) {
    const fixture = fixtures['content-types'][uid];
    const schema = schemas['content-types'][uid];

    created[schema.singularName] = await createFixtures(
      ctx.server,
      uid,
      typeof fixture === 'function' ? fixture(created) : fixture
    );
  }

  return created;
};

const sanitizedFixtures = async (created: Record<string, Fixture[]>) => {
  const sanitized: Record<string, Fixture[]> = {};

  for (const [name, entries] of Object.entries(created)) {
    sanitized[name] = await sanitizeFixtures(ctx.server, `api::${name}.${name}`, entries);
  }

  return sanitized;
};

const init = async () => {
  ctx = await setupApp({
    name: 'api-validate-validate-input',
    scaffold(app) {
      addSchemas(app);
      scaffoldFixtures(app);
      scaffoldServerScript(app, path.join(__dirname, 'server/validate-input.js'));
    },
    seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
  });

  data = await sanitizedFixtures(await addFixtures());

  rq = asRq(createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));
};

/** `strapi.contentAPI.validate.input(input, contentType, options)` in the server. */
const validateInput = (
  input: Record<string, unknown>,
  uid: UID.ContentType,
  options?: { route?: string }
) => runInServer(ctx.server, 'validate-input', 'validateInput', { uid, input, options });

const validDocInput = {
  name: 'string attr',
};

describe('Core API - Validate', () => {
  beforeAll(async () => {
    await init();
  });

  afterAll(stopAllServers);

  test.todo('validate input data type');
  test.todo('validate restricted relations');

  describe('Direct API - validate.input()', () => {
    const contentType: UID.ContentType = 'api::document.document';

    describe('Valid cases', () => {
      it('should accept valid input data', async () => {
        const input = {
          name: 'string attr',
          name_private: 'private name',
        };

        await expect(validateInput(input, contentType)).resolves.not.toThrow();
      });

      it('should accept relations', async () => {
        const input = {
          name: 'string attr',
          relations: [1],
        };

        await expect(validateInput(input, contentType)).resolves.not.toThrow();
      });

      it('should accept component data without id', async () => {
        const input = {
          name: 'string attr',
          componentA: {
            name: 'Component Name', // No id field - this should be allowed
          },
        };

        await expect(validateInput(input, contentType)).resolves.not.toThrow();
      });

      it('should accept nested component data without id', async () => {
        const input = {
          name: 'string attr',
          componentA: {
            name: 'Component Name',
            nestedComponent: {
              name: 'Nested Component Name', // No id field - this should be allowed
            },
          },
        };

        await expect(validateInput(input, contentType)).resolves.not.toThrow();
      });
    });

    describe('Invalid cases', () => {
      it('should throw error for unrecognized fields', async () => {
        const input = {
          name: 'string attr',
          unrecognizedField: 'should throw error',
        };

        await expect(validateInput(input, contentType)).rejects.toThrow();
      });

      it('should throw error for id field', async () => {
        const input = {
          name: 'string attr',
          id: 123,
        };

        await expect(validateInput(input, contentType)).rejects.toThrow();
      });

      it('should throw error for documentId field', async () => {
        const input = {
          name: 'string attr',
          documentId: 'some-doc-id',
        };

        await expect(validateInput(input, contentType)).rejects.toThrow();
      });

      it('should throw error for non-writable fields', async () => {
        const input = {
          name: 'string attr',
          name_non_writable: 'should throw error',
        };

        await expect(validateInput(input, contentType)).rejects.toThrow();
      });
    });

    describe('route.request.body (extra body params)', () => {
      it('allows extra body param from route at root and Zod parses', async () => {
        const route = 'body: { name: z.string(), clientMutationId: z.string().optional() }';

        const input = { name: 'string attr', clientMutationId: 'abc' };

        await expect(validateInput(input, contentType, { route })).resolves.not.toThrow();
      });

      it('throws when extra body param fails Zod validation', async () => {
        const route = 'body: { name: z.string(), clientMutationIdFail: z.string() }';

        const input = { name: 'string attr', clientMutationIdFail: 123 };

        await expect(validateInput(input, contentType, { route })).rejects.toThrow();
      });
    });

    describe('Direct API - validate.input() (continued)', () => {
      it('should accept id in component data (used to reference existing component for update)', async () => {
        const input = {
          name: 'string attr',
          componentA: {
            id: 1,
            name: 'Component Name',
          },
        };

        await expect(validateInput(input, contentType)).resolves.not.toThrow();
      });

      it('should accept id in nested component data (used to reference existing nested component for update)', async () => {
        const input = {
          name: 'string attr',
          componentA: {
            name: 'Component Name',
            nestedComponent: {
              id: 1,
              name: 'Nested Component Name',
            },
          },
        };

        await expect(validateInput(input, contentType)).resolves.not.toThrow();
      });

      it('should accept documentId in component data (used to reference existing component for update)', async () => {
        const input = {
          name: 'string attr',
          componentA: {
            documentId: 'some-doc-id',
            name: 'Component Name',
          },
        };

        await expect(validateInput(input, contentType)).resolves.not.toThrow();
      });

      it('should accept documentId in nested component data (used to reference existing nested component for update)', async () => {
        const input = {
          name: 'string attr',
          componentA: {
            name: 'Component Name',
            nestedComponent: {
              documentId: 'some-doc-id',
              name: 'Nested Component Name',
            },
          },
        };

        await expect(validateInput(input, contentType)).resolves.not.toThrow();
      });

      it('should accept id in repeatable component data', async () => {
        const input = {
          componentRepeat: [{ id: 1, name: 'A' }],
        };

        await expect(validateInput(input, contentType)).resolves.not.toThrow();
      });

      it('should accept mixed repeatable component data (some with id, some without)', async () => {
        const input = {
          componentRepeat: [{ id: 1, name: 'A' }, { name: 'B' }],
        };

        await expect(validateInput(input, contentType)).resolves.not.toThrow();
      });

      it('should accept id in dynamic zone component data', async () => {
        const input = {
          dz: [
            { __component: 'default.component-a', id: 1, name: 'DZ A' },
            { __component: 'default.component-b', id: 2, name: 'DZ B' },
          ],
        };

        await expect(validateInput(input, contentType)).resolves.not.toThrow();
      });
    });
  });

  describe.each<[string, 'post' | 'put', (doc: Fixture) => string]>([
    ['Create Input', 'post', () => '/api/documents'],
    ['Update Input', 'put', (doc) => `/api/documents/${doc.documentId}`],
  ])('%s', (description, method, urlFunc) => {
    let url: string;
    let createdDoc: Fixture;

    beforeAll(async () => {
      // For update tests, ensure we have a document with a component to update
      if (method === 'put') {
        const createRes = await rq.post('/api/documents', {
          body: {
            data: {
              name: 'Test Document for Update',
              componentA: {
                name: 'Initial Component Name',
                nestedComponent: {
                  name: 'Initial Nested Component Name',
                },
              },
              componentRepeat: [{ name: 'Initial Repeat 1' }, { name: 'Initial Repeat 2' }],
              dz: [
                { __component: 'default.component-a', name: 'Initial DZ A' },
                { __component: 'default.component-b', name: 'Initial DZ B' },
              ],
            },
          },
          qs: {
            populate: ['componentA.nestedComponent', 'componentRepeat', 'dz'],
          },
        });
        expect(createRes.status).toBe(201);
        createdDoc = createRes.body.data;
        url = urlFunc(createdDoc);
      } else {
        url = urlFunc(data.document[0]);
      }
    });

    describe('Valid cases', () => {
      const validAttributes: Array<[string, unknown]> = [
        ['name_private', 'private name'],
        ['password', 'mypasswordstring1234'],
        ['relations', [1]],
        ['private_relations', [1]],
        ['name_hidden', 'some hidden field'],
        ['name_private', 'some private field'],
        ['name_non_searchable', 'some non searchable field'],
      ];

      test.each(validAttributes)('%s', async (attribute, value) => {
        const res = await rq[method](url, {
          body: {
            data: {
              ...validDocInput,
              [attribute]: value,
            },
          },
        });
        expect(res.status).toBe(method === 'post' ? 201 : 200);
      });

      it('should accept component data without id', async () => {
        const res = await rq[method](url, {
          body: {
            data: {
              ...validDocInput,
              componentA: {
                name: 'Component Name', // No id field - this should be allowed
              },
            },
          },
        });
        expect(res.status).toBe(method === 'post' ? 201 : 200);
      });

      it('should accept nested component data without id', async () => {
        const res = await rq[method](url, {
          body: {
            data: {
              ...validDocInput,
              componentA: {
                name: 'Component Name',
                nestedComponent: {
                  name: 'Nested Component Name', // No id field - this should be allowed
                },
              },
            },
          },
        });
        expect(res.status).toBe(method === 'post' ? 201 : 200);
      });

      it('should accept repeatable component data without id', async () => {
        const res = await rq[method](url, {
          body: {
            data: {
              ...validDocInput,
              componentRepeat: [{ name: 'Repeat No ID' }],
            },
          },
        });
        expect(res.status).toBe(method === 'post' ? 201 : 200);
      });

      it('should accept repeatable component with id during UPDATE', async () => {
        if (method === 'put') {
          const getRes = await rq.get(url, {
            qs: { populate: ['componentRepeat'] },
          });
          expect(getRes.status).toBe(200);
          const repeatItems = getRes.body.data.componentRepeat;
          expect(repeatItems).toBeDefined();
          expect(repeatItems.length).toBeGreaterThan(0);

          const res = await rq[method](url, {
            body: {
              data: {
                ...validDocInput,
                componentRepeat: [
                  { id: repeatItems[0].id, name: 'Updated Repeat 1' },
                  { name: 'New Repeat Item' },
                ],
              },
            },
            qs: { populate: ['componentRepeat'] },
          });
          expect(res.status).toBe(200);
          expect(res.body.data.componentRepeat).toBeDefined();
          expect(res.body.data.componentRepeat.length).toBe(2);
          expect(res.body.data.componentRepeat[0].name).toBe('Updated Repeat 1');
          expect(res.body.data.componentRepeat[1].name).toBe('New Repeat Item');
        }
      });

      it('should accept dynamic zone component with id during UPDATE', async () => {
        if (method === 'put') {
          const getRes = await rq.get(url, {
            qs: { populate: ['dz'] },
          });
          expect(getRes.status).toBe(200);
          const dzItems = getRes.body.data.dz;
          expect(dzItems).toBeDefined();
          expect(dzItems.length).toBeGreaterThan(0);

          const res = await rq[method](url, {
            body: {
              data: {
                ...validDocInput,
                dz: [
                  {
                    __component: dzItems[0].__component,
                    id: dzItems[0].id,
                    name: 'Updated DZ Item',
                  },
                ],
              },
            },
            qs: { populate: ['dz'] },
          });
          expect(res.status).toBe(200);
          expect(res.body.data.dz).toBeDefined();
          expect(res.body.data.dz.length).toBe(1);
          expect(res.body.data.dz[0].name).toBe('Updated DZ Item');
        }
      });

      it('should accept id in component data during CREATE (validation/sanitization allow it, Document Service strips it)', async () => {
        if (method === 'post') {
          const res = await rq[method](url, {
            body: {
              data: {
                ...validDocInput,
                componentA: {
                  id: 999,
                  name: 'Component Name With ID',
                },
              },
            },
            qs: {
              populate: ['componentA'],
            },
          });
          expect(res.status).toBe(201);
          expect(res.body.data.componentA).toBeDefined();
          expect(res.body.data.componentA.id).toBeDefined();
          expect(res.body.data.componentA.id).not.toBe(999);
          expect(res.body.data.componentA.name).toBe('Component Name With ID');
        }
      });

      it('should accept id in nested component data during CREATE (validation/sanitization allow it, Document Service strips it)', async () => {
        if (method === 'post') {
          const res = await rq[method](url, {
            body: {
              data: {
                ...validDocInput,
                componentA: {
                  name: 'Component Name',
                  nestedComponent: {
                    id: 888,
                    name: 'Nested Component Name With ID',
                  },
                },
              },
            },
            qs: {
              populate: ['componentA.nestedComponent'],
            },
          });
          expect(res.status).toBe(201);
          expect(res.body.data.componentA.nestedComponent).toBeDefined();
          expect(res.body.data.componentA.nestedComponent.id).toBeDefined();
          expect(res.body.data.componentA.nestedComponent.id).not.toBe(888);
          expect(res.body.data.componentA.nestedComponent.name).toBe(
            'Nested Component Name With ID'
          );
        }
      });
    });

    describe('400 Bad Request cases', () => {
      it('empty body', async () => {
        const res = await rq[method](url, { body: {} });
        expect(res.status).toBe(400);
        const err = res.body.error;
        expect(err.message).toMatch(/Missing "data"/i);
      });

      const invalidAttributes: Array<[string, unknown]> = [
        ['id', 132456],
        ['documentId', 'somedocid'],
        ['name_non_writable', 'non-writable field'],
        ['createdAt', new Date().toISOString()],
        ['updatedAt', new Date().toISOString()],
        ['nonexistant_field', 'i do not exist on the schema'],
      ];

      test.each(invalidAttributes)('%s', async (attribute, value) => {
        const res = await rq[method](url, {
          body: {
            data: {
              ...validDocInput,
              [attribute]: value,
            },
          },
        });
        expect(res.status).toBe(400);
        const err = res.body.error;
        expect(err.message).toMatch(new RegExp(`invalid key ${attribute}`, 'i'));
        expect(err.details.key).toMatch(attribute);
        expect(err.details.source).toMatch('body');
      });

      it('should accept id in component data during UPDATE (validation/sanitization allow it, Document Service uses it for targeted update)', async () => {
        if (method === 'put' && createdDoc?.componentA?.id) {
          const getRes = await rq.get(url, {
            qs: {
              populate: ['componentA'],
            },
          });
          expect(getRes.status).toBe(200);
          const componentId = getRes.body.data.componentA?.id;
          const originalName = getRes.body.data.componentA?.name;
          expect(componentId).toBeDefined();
          expect(originalName).toBeDefined();

          const res = await rq[method](url, {
            body: {
              data: {
                name: 'Updated Document Name',
                componentA: {
                  id: componentId,
                  name: 'Updated Component Name',
                },
              },
            },
            qs: {
              populate: ['componentA'],
            },
          });
          expect(res.status).toBe(200);
          expect(res.body.data.componentA.id).toBe(componentId);
          expect(res.body.data.componentA.name).toBe('Updated Component Name');
          expect(res.body.data.componentA.name).not.toBe(originalName);
        }
      });

      it('should accept id in nested component data during UPDATE', async () => {
        if (method === 'put' && createdDoc?.componentA?.nestedComponent?.id) {
          const getRes = await rq.get(url, {
            qs: {
              populate: ['componentA.nestedComponent'],
            },
          });
          expect(getRes.status).toBe(200);
          const componentId = getRes.body.data.componentA?.id;
          const nestedComponentId = getRes.body.data.componentA?.nestedComponent?.id;
          const originalNestedName = getRes.body.data.componentA?.nestedComponent?.name;
          expect(componentId).toBeDefined();
          expect(nestedComponentId).toBeDefined();
          expect(originalNestedName).toBeDefined();

          const res = await rq[method](url, {
            body: {
              data: {
                name: 'Updated Document Name 2',
                componentA: {
                  id: componentId,
                  name: 'Updated Component Name',
                  nestedComponent: {
                    id: nestedComponentId,
                    name: 'Updated Nested Component Name',
                  },
                },
              },
            },
            qs: {
              populate: ['componentA.nestedComponent'],
            },
          });
          expect(res.status).toBe(200);
          expect(res.body.data.componentA.nestedComponent.id).toBe(nestedComponentId);
          expect(res.body.data.componentA.nestedComponent.name).toBe(
            'Updated Nested Component Name'
          );
          expect(res.body.data.componentA.nestedComponent.name).not.toBe(originalNestedName);
        }
      });

      it('should accept documentId in component data', async () => {
        if (method === 'put') {
          const res = await rq[method](url, {
            body: {
              data: {
                ...validDocInput,
                componentA: {
                  documentId: 'some-doc-id', // Validation and sanitization allow this
                  name: 'Component Name',
                },
              },
            },
          });
          expect(res.status).toBe(200);
        }
      });

      it('should accept documentId in nested component data (validation/sanitization allow it)', async () => {
        if (method === 'put') {
          // documentId in nested component data is allowed by validation/sanitization
          // Note: Components may not have documentId fields, but validation should still allow it
          const res = await rq[method](url, {
            body: {
              data: {
                ...validDocInput,
                componentA: {
                  name: 'Component Name',
                  nestedComponent: {
                    documentId: 'some-doc-id', // Validation and sanitization allow this
                    name: 'Nested Component Name',
                  },
                },
              },
            },
          });
          expect(res.status).toBe(200);
        }
      });
    });
  });
});
